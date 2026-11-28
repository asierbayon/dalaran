import { describe, expect, it } from 'vitest';
import { encodeChunk } from '../src/binary';
import { clipFromM2, decodeClip, encodeClip, samplePose, skinPositions } from '../src/doodadAnim';
import { chunkOrigin } from '../src/coords';
import { liquidColor, meshFromLiquids, parseMh2o } from '../src/liquid';
import { decodeMesh, encodeMesh, createMutableMesh, finishMesh, pushVertex } from '../src/meshFormat';
import { parseWmoGroup, wmoBlendsSecondLayer } from '../src/parsers/wmo';

describe('liquids', () => {
  it('places an MH2O quad on absolute heights at the chunk corner', () => {
    const data = new Uint8Array(3096 + 16);
    const view = new DataView(data.buffer);
    view.setUint32(0, 3072, true);
    view.setUint32(4, 1, true);
    view.setUint16(3072, 1, true);
    view.setFloat32(3072 + 4, 5, true);
    view.setFloat32(3072 + 8, 5, true);
    data[3072 + 14] = 1;
    data[3072 + 15] = 1;
    view.setUint32(3072 + 20, 3096, true);
    for (let i = 0; i < 4; i += 1) {
      view.setFloat32(3096 + i * 4, 9, true);
    }
    const chunks = parseMh2o(data);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.indexX).toBe(0);
    expect(chunks[0]?.instances[0]?.liquidType).toBe(1);
    const [originX, originY] = chunkOrigin(21, 30, 0, 0);
    const mesh = meshFromLiquids(21, 30, chunks);
    expect(mesh.indices.length).toBe(6);
    expect(mesh.positions[0]).toBeCloseTo(originX);
    expect(mesh.positions[1]).toBeCloseTo(originY);
    expect(mesh.positions[2]).toBeCloseTo(9);
    expect(liquidColor(3)[0]).toBeGreaterThan(liquidColor(1)[0]);
    expect(liquidColor(4)[1]).toBeGreaterThan(liquidColor(1)[1]);
  });

  it('skips a cell whose exists bit is clear and uses minHeight when there is no height map', () => {
    const data = new Uint8Array(3072 + 24 + 1);
    const view = new DataView(data.buffer);
    view.setUint32(0, 3072, true);
    view.setUint32(4, 1, true);
    view.setUint16(3072, 2, true);
    view.setUint16(3072 + 2, 2, true);
    view.setFloat32(3072 + 4, 4, true);
    data[3072 + 14] = 1;
    data[3072 + 15] = 1;
    view.setUint32(3072 + 16, 3096, true);
    data[3096] = 0;
    const chunks = parseMh2o(data);
    expect(meshFromLiquids(21, 30, chunks).indices.length).toBe(0);
    data[3096] = 1;
    const present = parseMh2o(data);
    const mesh = meshFromLiquids(21, 30, present);
    expect(mesh.positions[2]).toBeCloseTo(0);
  });
});

describe('doodad animation', () => {
  it('plays a linear stand translation halfway and keeps a child in its parent', () => {
    const model = standModel();
    const clip = clipFromM2(model);
    expect(clip?.duration).toBe(1000);
    expect(clip?.bones).toHaveLength(2);
    const pose = new Float32Array(2 * 16);
    samplePose(clip ?? { bones: [] }, 500, pose);
    const weights = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0]);
    const bones = Uint8Array.from([0, 0, 0, 0, 1, 0, 0, 0]);
    const bind = new Float32Array([0, 0, 0, 0, 0, 0]);
    const skinned = new Float32Array(6);
    skinPositions(bind, weights, bones, pose, skinned);
    expect(skinned[0]).toBeCloseTo(1);
    expect(skinned[1]).toBeCloseTo(0);
    expect(skinned[3]).toBeCloseTo(1);
    expect(skinned[4]).toBeCloseTo(1);
    const round = decodeClip(encodeClip({
      duration: clip?.duration ?? 0,
      bones: clip?.bones ?? [],
      weights,
      indices: bones,
    }));
    expect(round.duration).toBe(1000);
    expect(round.bones[1]?.parent).toBe(0);
  });
});

describe('wmo shader layers', () => {
  it('keeps the second UV set and the blend alpha', () => {
    const verts = new Uint8Array(12);
    const view = new DataView(verts.buffer);
    view.setFloat32(8, 1, true);
    const indices = new Uint8Array([0, 0, 0, 0, 0, 0]);
    const uv0 = new Uint8Array(8);
    const uv0View = new DataView(uv0.buffer);
    uv0View.setFloat32(0, 0.25, true);
    uv0View.setFloat32(4, 0.75, true);
    const uv1 = new Uint8Array(8);
    const uv1View = new DataView(uv1.buffer);
    uv1View.setFloat32(0, 0.5, true);
    uv1View.setFloat32(4, 0.125, true);
    const color = new Uint8Array([0, 0, 0, 200]);
    const header = new Uint8Array(68);
    new DataView(header.buffer).setUint32(8, 0x03000004, true);
    const nested = concat(
      encodeChunk('MOVT', verts),
      encodeChunk('MOVI', indices),
      encodeChunk('MOTV', uv0),
      encodeChunk('MOTV', uv1),
      encodeChunk('MOCV', color),
      encodeChunk('MOCV', new Uint8Array([0, 0, 0, 64])),
    );
    const group = parseWmoGroup(concat(encodeChunk('MOGP', concat(header, nested))));
    expect(group.uvs[0]).toBeCloseTo(0.25);
    expect(group.uvs[1]).toBeCloseTo(0.75);
    expect(group.uvs2?.[0]).toBeCloseTo(0.5);
    expect(group.uvs2?.[1]).toBeCloseTo(0.125);
    expect(group.blendWeights?.[0]).toBe(64);
    expect(wmoBlendsSecondLayer(6, 'World\\b.blp')).toBe(true);
    expect(wmoBlendsSecondLayer(3, 'World\\env.blp')).toBe(false);
    expect(wmoBlendsSecondLayer(6, null)).toBe(false);
  });

  it('round-trips a second UV set', () => {
    const mesh = createMutableMesh();
    const index = pushVertex(mesh, 0, 0, 1, 0, 0, 1, 0.2, 0.3, 255, 255, 255, 128, 0.4, 0.6);
    mesh.indices.push(index, index, index);
    mesh.batches.push({ indexStart: 0, indexCount: 3, material: 0 });
    const decoded = decodeMesh(encodeMesh(finishMesh(mesh)));
    expect(decoded.uvs2?.[0]).toBeCloseTo(0.4);
    expect(decoded.uvs2?.[1]).toBeCloseTo(0.6);
    expect(decoded.colors[3]).toBe(128);
  });
});

const standModel = (): Uint8Array => {
  const data = new Uint8Array(0x1e0);
  const view = new DataView(data.buffer);
  data.set(new TextEncoder().encode('MD20'), 0);
  view.setUint32(4, 264, true);
  view.setUint32(0x1c, 1, true);
  view.setUint32(0x20, 0x80, true);
  view.setUint32(0x2c, 2, true);
  view.setUint32(0x30, 0xc0, true);
  view.setUint32(0x84, 1000, true);
  view.setUint32(0x8c, 0x20, true);
  const writeBone = (bone: number, parent: number, track: number): void => {
    const offset = 0xc0 + bone * 88;
    view.setInt16(offset + 8, parent, true);
    view.setUint16(offset + 16, 1, true);
    view.setUint16(offset + 18, 0xffff, true);
    view.setUint32(offset + 20, 1, true);
    view.setUint32(offset + 24, track, true);
    view.setUint32(offset + 28, 1, true);
    view.setUint32(offset + 32, track + 8, true);
    view.setUint16(offset + 38, 0xffff, true);
    view.setUint16(offset + 58, 0xffff, true);
  };
  writeBone(0, -1, 0x170);
  writeBone(1, 0, 0x1a8);
  const writeKeys = (track: number, timesAt: number, valuesAt: number, axis: number, end: number): void => {
    view.setUint32(track, 2, true);
    view.setUint32(track + 4, timesAt, true);
    view.setUint32(track + 8, 2, true);
    view.setUint32(track + 12, valuesAt, true);
    view.setUint32(timesAt, 0, true);
    view.setUint32(timesAt + 4, 1000, true);
    view.setFloat32(valuesAt + 12 + axis * 4, end, true);
  };
  writeKeys(0x170, 0x180, 0x190, 0, 2);
  writeKeys(0x1a8, 0x1b8, 0x1c8, 1, 2);
  return data;
};

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
