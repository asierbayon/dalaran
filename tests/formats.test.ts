import { describe, expect, it } from 'vitest';
import { encodeChunk, Writer } from '../src/binary';
import { tileIndex, tileOrigin, vertexWorld } from '../src/coords';
import { placementMatrix, transformPoint } from '../src/math';
import { decodeMesh, encodeMesh, createMutableMesh, finishMesh, pushVertex } from '../src/meshFormat';
import { parseAdt } from '../src/parsers/adt';
import { decodeBlp } from '../src/parsers/blp';
import { parseM2 } from '../src/parsers/m2';
import { hashString, MPQ_HASH_FILE_KEY, openMpqBytes, writeMpq } from '../src/parsers/mpq';
import { parseWmoGroup, parseWmoRoot, triangleCollides } from '../src/parsers/wmo';
import { decodeHeightfield, encodeHeightfield, sampleChunkHeight } from '../src/terrain';

describe('mpq', () => {
  it('matches the known Storm hash keys', () => {
    expect(hashString('(hash table)', MPQ_HASH_FILE_KEY)).toBe(0xc3af3770);
    expect(hashString('(block table)', MPQ_HASH_FILE_KEY)).toBe(0xec83b3a3);
  });

  it('round-trips a zlib-compressed file through an encrypted table', () => {
    const payload = new TextEncoder().encode('dalaran-walker');
    const archive = writeMpq([{ path: 'World\\Maps\\Northrend\\note.txt', data: payload }]);
    const mpq = openMpqBytes(archive);
    const read = mpq.read('world/maps/northrend/note.txt');
    expect(read).not.toBeNull();
    expect(new TextDecoder().decode(read ?? new Uint8Array())).toBe('dalaran-walker');
    expect(mpq.read('missing.bin')).toBeNull();
  });
});

describe('blp', () => {
  it('decodes a palette image', () => {
    const header = new Uint8Array(148 + 1024 + 4);
    const view = new DataView(header.buffer);
    header.set(new TextEncoder().encode('BLP2'), 0);
    view.setUint32(4, 1, true);
    header[8] = 1;
    header[9] = 8;
    view.setUint32(12, 2, true);
    view.setUint32(16, 2, true);
    view.setUint32(20, 148 + 1024, true);
    view.setUint32(84, 4, true);
    header[148] = 10;
    header[149] = 20;
    header[150] = 30;
    header[151] = 255;
    header[148 + 4] = 0;
    header[149 + 4] = 0;
    header[150 + 4] = 255;
    header[151 + 4] = 128;
    header[148 + 1024] = 0;
    header[148 + 1025] = 1;
    header[148 + 1026] = 0;
    header[148 + 1027] = 1;
    const image = decodeBlp(header);
    expect(image.width).toBe(2);
    expect(image.height).toBe(2);
    expect(Array.from(image.rgba.slice(0, 4))).toEqual([30, 20, 10, 255]);
    expect(Array.from(image.rgba.slice(4, 8))).toEqual([255, 0, 0, 128]);
  });

  it('decodes a solid DXT1 block', () => {
    const bytes = new Uint8Array(148 + 8);
    const view = new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode('BLP2'), 0);
    view.setUint32(4, 1, true);
    bytes[8] = 2;
    bytes[10] = 0;
    view.setUint32(12, 4, true);
    view.setUint32(16, 4, true);
    view.setUint32(20, 148, true);
    view.setUint32(84, 8, true);
    view.setUint16(148, 0xffff, true);
    view.setUint16(150, 0x0000, true);
    view.setUint32(152, 0, true);
    const image = decodeBlp(bytes);
    expect(image.rgba[0]).toBe(255);
    expect(image.rgba[1]).toBe(255);
    expect(image.rgba[2]).toBe(255);
    expect(image.rgba[3]).toBe(255);
  });
});

describe('adt', () => {
  it('reads a chunk height and a Dalaran placement', () => {
    const baseX = tileOrigin(21);
    const baseY = tileOrigin(30);
    const header = new Uint8Array(128);
    const view = new DataView(header.buffer);
    view.setUint32(4, 0, true);
    view.setUint32(8, 0, true);
    view.setFloat32(0x68, 64, true);
    view.setFloat32(0x6c, baseX, true);
    view.setFloat32(0x70, baseY, true);
    const heights = new Writer();
    for (let i = 0; i < 145; i += 1) {
      heights.f32(i === 0 ? 2 : 0);
    }
    const layers = new Writer();
    layers.u32(0);
    layers.u32(0);
    layers.u32(0);
    layers.u32(0xffffffff);
    const mcnk = encodeChunk('MCNK', concat(header, encodeChunk('MCVT', heights.toUint8Array()), encodeChunk('MCLY', layers.toUint8Array())));
    const mtex = encodeChunk('MTEX', cString('tileset\\test.blp'));
    const mwmo = encodeChunk('MWMO', cString('World\\wmo\\Northrend\\Dalaran\\ND_Dalaran.wmo'));
    const mwid = encodeChunk('MWID', u32bytes(0));
    const modf = new Writer();
    modf.u32(0);
    modf.u32(7);
    modf.f32(100);
    modf.f32(200);
    modf.f32(50);
    modf.f32(0);
    modf.f32(0);
    modf.f32(90);
    modf.zeros(24);
    modf.u16(0);
    modf.u16(0);
    modf.u16(0);
    modf.u16(0);
    const adt = parseAdt(concat(encodeChunk('MVER', u32bytes(18)), mtex, mwmo, mwid, encodeChunk('MODF', modf.toUint8Array()), mcnk));
    expect(adt.wmoPlacements[0]?.path).toContain('ND_Dalaran.wmo');
    expect(adt.wmoPlacements[0]?.rotation[2]).toBe(90);
    const chunk = adt.chunks[0];
    expect(chunk?.texture).toBe('tileset\\test.blp');
    const world = vertexWorld(chunk?.baseX ?? 0, chunk?.baseY ?? 0, chunk?.baseZ ?? 0, 0, 0, chunk?.heights[0] ?? 0);
    expect(world[0]).toBeCloseTo(baseX);
    expect(world[1]).toBeCloseTo(baseY);
    expect(world[2]).toBeCloseTo(66);
    expect(tileIndex(baseX - 1)).toBe(21);
  });
});

describe('wmo', () => {
  it('reads a floor quad and keeps collision on render faces', () => {
    const rootHeader = new Uint8Array(64);
    const rootView = new DataView(rootHeader.buffer);
    rootView.setUint32(4, 1, true);
    const motx = encodeChunk('MOTX', cString('World\\floor.blp'));
    const momt = new Uint8Array(64);
    const material = encodeChunk('MOMT', momt);
    const root = parseWmoRoot(concat(encodeChunk('MVER', u32bytes(17)), encodeChunk('MOHD', rootHeader), motx, material));
    expect(root.groupCount).toBe(1);
    expect(root.materials[0]?.texture).toBe('World\\floor.blp');

    const verts = new Writer();
    for (const corner of [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]]) {
      verts.f32(corner[0] ?? 0);
      verts.f32(corner[1] ?? 0);
      verts.f32(corner[2] ?? 0);
    }
    const indices = new Writer();
    for (const index of [0, 1, 2, 0, 2, 3]) {
      indices.u16(index);
    }
    const polys = new Uint8Array([0x28, 0, 0x28, 0]);
    const header = new Uint8Array(68);
    const nested = concat(
      encodeChunk('MOPY', polys),
      encodeChunk('MOVI', indices.toUint8Array()),
      encodeChunk('MOVT', verts.toUint8Array()),
    );
    const group = parseWmoGroup(concat(encodeChunk('MVER', u32bytes(17)), encodeChunk('MOGP', concat(header, nested))));
    expect(group.vertices[3]).toBe(4);
    expect(group.indices[5]).toBe(3);
    expect(triangleCollides(group.triangleFlags[0] ?? 0)).toBe(true);
    expect(triangleCollides(0x04)).toBe(false);
  });
});

describe('m2', () => {
  it('reads a bind-pose triangle through the skin lookup', () => {
    const model = new Uint8Array(0x220);
    const view = new DataView(model.buffer);
    model.set(new TextEncoder().encode('MD20'), 0);
    view.setUint32(4, 264, true);
    view.setUint32(0x08, 5, true);
    view.setUint32(0x0c, 0x1e0, true);
    view.setUint32(0x3c, 3, true);
    view.setUint32(0x40, 0x130, true);
    view.setUint32(0x44, 1, true);
    view.setUint32(0x50, 1, true);
    view.setUint32(0x54, 0x1c0, true);
    view.setUint32(0x70, 1, true);
    view.setUint32(0x74, 0x1d0, true);
    view.setUint32(0x80, 1, true);
    view.setUint32(0x84, 0x1d4, true);
    const corners = [
      [0, 0, 1],
      [2, 0, 1],
      [0, 2, 1],
    ];
    corners.forEach((corner, index) => {
      const offset = 0x130 + index * 48;
      view.setFloat32(offset, corner[0] ?? 0, true);
      view.setFloat32(offset + 4, corner[1] ?? 0, true);
      view.setFloat32(offset + 8, corner[2] ?? 0, true);
      view.setFloat32(offset + 20, 0, true);
      view.setFloat32(offset + 24, 0, true);
      view.setFloat32(offset + 28, 1, true);
    });
    view.setUint32(0x1c0 + 8, 16, true);
    view.setUint32(0x1c0 + 12, 0x1f0, true);
    view.setUint16(0x1d0, 0x0004, true);
    view.setUint16(0x1d2, 1, true);
    view.setUint16(0x1d4, 0, true);
    model.set(new TextEncoder().encode('lamp'), 0x1e0);
    model.set(new TextEncoder().encode('World\\test.blp'), 0x1f0);

    const skin = new Uint8Array(0x90);
    const skinView = new DataView(skin.buffer);
    skin.set(new TextEncoder().encode('SKIN'), 0);
    skinView.setUint32(4, 3, true);
    skinView.setUint32(8, 0x30, true);
    skinView.setUint32(12, 3, true);
    skinView.setUint32(16, 0x38, true);
    skinView.setUint32(28, 1, true);
    skinView.setUint32(32, 0x40, true);
    skinView.setUint32(36, 1, true);
    skinView.setUint32(40, 0x70, true);
    skinView.setUint16(0x30, 2, true);
    skinView.setUint16(0x32, 1, true);
    skinView.setUint16(0x34, 0, true);
    skinView.setUint16(0x38, 0, true);
    skinView.setUint16(0x3a, 1, true);
    skinView.setUint16(0x3c, 2, true);
    skinView.setUint16(0x40 + 8, 0, true);
    skinView.setUint16(0x40 + 10, 3, true);
    skinView.setUint16(0x70 + 4, 0, true);
    skinView.setUint16(0x70 + 10, 0, true);
    skinView.setUint16(0x70 + 16, 0, true);

    const parsed = parseM2(model, skin);
    expect(parsed.positions[0]).toBe(0);
    expect(parsed.indices[0]).toBe(2);
    expect(parsed.indices[1]).toBe(1);
    expect(parsed.indices[2]).toBe(0);
    expect(parsed.batches[0]?.texture).toBe('World\\test.blp');
    expect(parsed.batches[0]?.twoSided).toBe(true);
    expect(parsed.batches[0]?.blend).toBe('cutout');
  });
});

describe('placement and meshes', () => {
  it('turns a model-space point into world space', () => {
    const matrix = placementMatrix([10, 20, 30], [0, 0, 90]);
    const point = transformPoint(matrix, 1, 0, 0);
    expect(point[0]).toBeCloseTo(10);
    expect(point[1]).toBeCloseTo(21);
    expect(point[2]).toBeCloseTo(30);
  });

  it('round-trips a mesh and a heightfield', () => {
    const mesh = createMutableMesh();
    const a = pushVertex(mesh, 0, 0, 1, 0, 0, 1, 0, 0);
    const b = pushVertex(mesh, 2, 0, 1, 0, 0, 1, 1, 0);
    const c = pushVertex(mesh, 0, 2, 1, 0, 0, 1, 0, 1);
    mesh.indices.push(a, b, c);
    mesh.batches.push({ indexStart: 0, indexCount: 3, material: 0 });
    const decoded = decodeMesh(encodeMesh(finishMesh(mesh)));
    expect(decoded.positions[2]).toBeCloseTo(1);
    expect(decoded.indices[2]).toBe(2);
    const heights = new Float32Array(145);
    heights[0] = 5;
    const chunk = { baseX: tileOrigin(21), baseY: tileOrigin(30), baseZ: 10, holes: 0, heights, texture: null };
    const loaded = decodeHeightfield(encodeHeightfield([chunk]));
    expect(sampleChunkHeight(loaded[0] ?? chunk, chunk.baseX, chunk.baseY)).toBeCloseTo(15);
  });
});

const concat = (...parts: Uint8Array[]): Uint8Array => {
  let length = 0;
  for (const part of parts) {
    length += part.length;
  }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const cString = (value: string): Uint8Array => {
  const bytes = new TextEncoder().encode(value);
  const out = new Uint8Array(bytes.length + 1);
  out.set(bytes, 0);
  return out;
};

const u32bytes = (value: number): Uint8Array => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
};
