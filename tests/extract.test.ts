import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeChunk, Writer } from '../src/binary';
import { tileOrigin } from '../src/coords';
import { extractDalaran } from '../src/extract/pipeline';
import { decodeMesh } from '../src/meshFormat';
import { PNG } from 'pngjs';
import { writeMpq } from '../src/parsers/mpq';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('extract pipeline', () => {
  it('builds a walkable manifest from a synthetic client', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dalaran-client-'));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'dalaran-out-'));
    temps.push(root, out);
    fs.mkdirSync(path.join(root, 'Data'));
    const archive = writeMpq([
      { path: 'World\\test.blp', data: paletteBlp() },
      { path: 'World\\doodad.m2', data: buildModel() },
      { path: 'World\\doodad00.skin', data: buildSkin() },
      { path: 'World\\wmo\\Northrend\\Dalaran\\ND_Dalaran.wmo', data: buildWmoRoot() },
      { path: 'World\\wmo\\Northrend\\Dalaran\\ND_Dalaran_000.wmo', data: buildWmoGroup() },
      { path: 'World\\Maps\\Northrend\\Northrend_21_30.adt', data: buildAdt() },
    ]);
    fs.writeFileSync(path.join(root, 'Data', 'lichking.MPQ'), archive);

    const result = extractDalaran({
      client: root,
      outDir: out,
      tiles: { minX: 21, maxX: 21, minY: 30, maxY: 30 },
      textureSize: 32,
    });

    expect(result.manifest.tiles).toHaveLength(1);
    expect(result.manifest.wmos[0]?.name).toContain('ND_Dalaran');
    expect(result.manifest.wmos[0]?.doodads.length).toBeGreaterThan(0);
    expect(result.manifest.spawn.z).toBeGreaterThan(49);
    expect(result.manifest.spawn.z).toBeLessThan(52);
    const meshUrl = result.manifest.wmos[0]?.groups[0]?.mesh.url ?? '';
    const decoded = decodeMesh(fs.readFileSync(path.join(out, meshUrl)));
    const nearOrigin = Array.from(decoded.positions).some((_, index) => {
      if (index % 3 !== 0) {
        return false;
      }
      const x = decoded.positions[index] ?? 0;
      const y = decoded.positions[index + 1] ?? 0;
      const z = decoded.positions[index + 2] ?? 0;
      return Math.abs(x - 100) < 0.01 && Math.abs(y - 200) < 0.01 && Math.abs(z - 50) < 0.01;
    });
    expect(nearOrigin).toBe(true);
    expect(decoded.uvs[0]).toBeCloseTo(0.25);
    expect(decoded.uvs[1]).toBeCloseTo(0.75);
    expect(fs.existsSync(path.join(out, 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(out, 'textures', 'world', 'test.png'))).toBe(true);
    const terrain = PNG.sync.read(fs.readFileSync(path.join(out, 'textures', 'terrain', 'northrend_21_30.png')));
    expect(terrain.data[0]).toBe(180);
    expect(terrain.data[1]).toBe(140);
    expect(terrain.data[2]).toBe(90);
  });
});

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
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
  out.set(bytes);
  return out;
};

const u32 = (value: number): Uint8Array => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
};

const paletteBlp = (): Uint8Array => {
  const bytes = new Uint8Array(148 + 1024 + 4);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('BLP2'));
  view.setUint32(4, 1, true);
  bytes[8] = 1;
  bytes[9] = 8;
  view.setUint32(12, 2, true);
  view.setUint32(16, 2, true);
  view.setUint32(20, 148 + 1024, true);
  view.setUint32(84, 4, true);
  bytes[150] = 180;
  bytes[149] = 140;
  bytes[148] = 90;
  bytes[151] = 255;
  return bytes;
};

const buildAdt = (): Uint8Array => {
  const baseX = tileOrigin(21);
  const baseY = tileOrigin(30);
  const header = new Uint8Array(128);
  const view = new DataView(header.buffer);
  view.setFloat32(0x68, 20, true);
  view.setFloat32(0x6c, baseX, true);
  view.setFloat32(0x70, baseY, true);
  const heights = new Writer();
  for (let i = 0; i < 145; i += 1) {
    heights.f32(0);
  }
  const layers = new Writer();
  layers.u32(0);
  layers.zeros(12);
  const mcnk = encodeChunk('MCNK', concat(header, encodeChunk('MCVT', heights.toUint8Array()), encodeChunk('MCLY', layers.toUint8Array())));
  const modf = new Writer();
  modf.u32(0);
  modf.u32(1);
  modf.f32(100);
  modf.f32(200);
  modf.f32(50);
  modf.f32(0);
  modf.f32(0);
  modf.f32(0);
  modf.f32(100);
  modf.f32(200);
  modf.f32(50);
  modf.f32(110);
  modf.f32(210);
  modf.f32(70);
  modf.u16(0);
  modf.u16(0);
  modf.u16(0);
  modf.u16(0);
  const mddf = new Writer();
  mddf.u32(0);
  mddf.u32(2);
  mddf.f32(105);
  mddf.f32(205);
  mddf.f32(50);
  mddf.f32(0);
  mddf.f32(0);
  mddf.f32(0);
  mddf.u16(1024);
  mddf.u16(0);
  return concat(
    encodeChunk('MVER', u32(18)),
    encodeChunk('MTEX', cString('World\\test.blp')),
    encodeChunk('MMDX', cString('World\\doodad.m2')),
    encodeChunk('MMID', u32(0)),
    encodeChunk('MWMO', cString('World\\wmo\\Northrend\\Dalaran\\ND_Dalaran.wmo')),
    encodeChunk('MWID', u32(0)),
    encodeChunk('MDDF', mddf.toUint8Array()),
    encodeChunk('MODF', modf.toUint8Array()),
    mcnk,
  );
};

const buildWmoRoot = (): Uint8Array => {
  const header = new Uint8Array(64);
  new DataView(header.buffer).setUint32(4, 1, true);
  const mods = new Uint8Array(32);
  const modsView = new DataView(mods.buffer);
  mods.set(new TextEncoder().encode('Set_$DefaultGlobal'), 0);
  modsView.setUint32(0x14, 0, true);
  modsView.setUint32(0x18, 1, true);
  const modd = new Uint8Array(40);
  const doodad = new DataView(modd.buffer);
  doodad.setFloat32(4, 1, true);
  doodad.setFloat32(8, 2, true);
  doodad.setFloat32(12, 0, true);
  doodad.setFloat32(28, 1, true);
  doodad.setFloat32(32, 1, true);
  return concat(
    encodeChunk('MVER', u32(17)),
    encodeChunk('MOHD', header),
    encodeChunk('MOTX', cString('World\\test.blp')),
    encodeChunk('MOMT', new Uint8Array(64)),
    encodeChunk('MODS', mods),
    encodeChunk('MODN', cString('World\\doodad.m2')),
    encodeChunk('MODD', modd),
  );
};

const buildWmoGroup = (): Uint8Array => {
  const verts = new Writer();
  for (const corner of [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]) {
    verts.f32(corner[0] ?? 0);
    verts.f32(corner[1] ?? 0);
    verts.f32(corner[2] ?? 0);
  }
  const normals = new Writer();
  for (let i = 0; i < 4; i += 1) {
    normals.f32(0);
    normals.f32(0);
    normals.f32(1);
  }
  const uvs = new Writer();
  uvs.f32(0.25);
  uvs.f32(0.75);
  for (let i = 1; i < 4; i += 1) {
    uvs.f32(0);
    uvs.f32(0);
  }
  const indices = new Writer();
  for (const index of [0, 1, 2, 0, 2, 3]) {
    indices.u16(index);
  }
  const batch = new Uint8Array(24);
  const batchView = new DataView(batch.buffer);
  batchView.setUint32(0x0c, 0, true);
  batchView.setUint16(0x10, 6, true);
  batch[0x17] = 0;
  const nested = concat(
    encodeChunk('MOPY', new Uint8Array([0x28, 0, 0x28, 0])),
    encodeChunk('MOVI', indices.toUint8Array()),
    encodeChunk('MOVT', verts.toUint8Array()),
    encodeChunk('MONR', normals.toUint8Array()),
    encodeChunk('MOTV', uvs.toUint8Array()),
    encodeChunk('MOBA', batch),
  );
  return concat(encodeChunk('MVER', u32(17)), encodeChunk('MOGP', concat(new Uint8Array(68), nested)));
};

const buildModel = (): Uint8Array => {
  const model = new Uint8Array(0x220);
  const view = new DataView(model.buffer);
  model.set(new TextEncoder().encode('MD20'));
  view.setUint32(4, 264, true);
  view.setUint32(0x08, 5, true);
  view.setUint32(0x0c, 0x1e0, true);
  view.setUint32(0x3c, 3, true);
  view.setUint32(0x40, 0x130, true);
  view.setUint32(0x50, 1, true);
  view.setUint32(0x54, 0x1c0, true);
  view.setUint32(0x70, 1, true);
  view.setUint32(0x74, 0x1d0, true);
  view.setUint32(0x80, 1, true);
  view.setUint32(0x84, 0x1d4, true);
  view.setFloat32(0x130, 0, true);
  view.setFloat32(0x130 + 48, 1, true);
  view.setFloat32(0x130 + 96 + 4, 1, true);
  view.setFloat32(0x130 + 28, 1, true);
  view.setFloat32(0x130 + 48 + 28, 1, true);
  view.setFloat32(0x130 + 96 + 28, 1, true);
  view.setUint32(0x1c0 + 8, 16, true);
  view.setUint32(0x1c0 + 12, 0x1f0, true);
  view.setUint16(0x1d4, 0, true);
  model.set(new TextEncoder().encode('lamp'), 0x1e0);
  model.set(new TextEncoder().encode('World\\test.blp'), 0x1f0);
  return model;
};

const buildSkin = (): Uint8Array => {
  const skin = new Uint8Array(0x90);
  const view = new DataView(skin.buffer);
  skin.set(new TextEncoder().encode('SKIN'));
  view.setUint32(4, 3, true);
  view.setUint32(8, 0x30, true);
  view.setUint32(12, 3, true);
  view.setUint32(16, 0x38, true);
  view.setUint32(28, 1, true);
  view.setUint32(32, 0x40, true);
  view.setUint32(36, 1, true);
  view.setUint32(40, 0x70, true);
  view.setUint16(0x30, 0, true);
  view.setUint16(0x32, 1, true);
  view.setUint16(0x34, 2, true);
  view.setUint16(0x38, 0, true);
  view.setUint16(0x3a, 1, true);
  view.setUint16(0x3c, 2, true);
  view.setUint16(0x48, 0, true);
  view.setUint16(0x4a, 3, true);
  view.setUint16(0x74, 0, true);
  view.setUint16(0x7a, 0, true);
  view.setUint16(0x80, 0, true);
  return skin;
};
