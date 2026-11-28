import { describe, expect, it } from 'vitest';
import { encodeChunk, Writer } from '../src/binary';
import { parseAdt } from '../src/parsers/adt';
import type { RgbaImage } from '../src/parsers/blp';
import { meshFromChunks } from '../src/terrain';
import {
  alphasForChunk,
  blendChunk,
  blendWeights,
  decompressAlpha,
  expandNibbleAlpha,
} from '../src/terrainBlend';

const solid = (red: number, green: number, blue: number): RgbaImage => {
  return {
    width: 2,
    height: 2,
    rgba: Uint8Array.from([red, green, blue, 255, red, green, blue, 255, red, green, blue, 255, red, green, blue, 255]),
  };
};

describe('terrain layer blend', () => {
  it('gives the base layer whatever the other weights leave', () => {
    expect(blendWeights([1, 0])).toEqual({ base: 0, layers: [1, 0] });
    expect(blendWeights([0.25, 0.25]).base).toBeCloseTo(0.5);
    expect(blendWeights([0.8, 0.8]).base).toBe(0);
  });

  it('paints a full second layer over the first and mixes a half weight', () => {
    const red = solid(255, 0, 0);
    const blue = solid(0, 0, 255);
    const full = new Uint8Array(64 * 64).fill(255);
    const covered = blendChunk([red, blue], [full], 4);
    expect(covered.rgba[0]).toBe(0);
    expect(covered.rgba[2]).toBe(255);
    const half = new Uint8Array(64 * 64).fill(128);
    const mixed = blendChunk([red, blue], [half], 4);
    const weight = 128 / 255;
    expect(mixed.rgba[0]).toBe(Math.round(255 * (1 - weight)));
    expect(mixed.rgba[2]).toBe(Math.round(255 * weight));
  });

  it('adds a third layer with the Northrend sum and clamps', () => {
    const red = solid(255, 0, 0);
    const green = solid(0, 255, 0);
    const blue = solid(0, 0, 255);
    const full = new Uint8Array(64 * 64).fill(255);
    const out = blendChunk([red, green, blue], [full, full], 2);
    expect(out.rgba[0]).toBe(0);
    expect(out.rgba[1]).toBe(255);
    expect(out.rgba[2]).toBe(255);
  });

  it('decompresses a fill-mode alpha map and stops at 4096', () => {
    const packed: number[] = [];
    for (let line = 0; line < 64; line += 1) {
      packed.push(0xc0, 200);
    }
    packed.push(0xc0, 1);
    const alpha = decompressAlpha(Uint8Array.from(packed));
    expect(alpha).toHaveLength(4096);
    expect(alpha[0]).toBe(200);
    expect(alpha[4095]).toBe(200);
  });

  it('expands 4-bit alphas low nibble first, and duplicates the 63 edge when unfixed', () => {
    const raw = new Uint8Array(2048);
    raw[0] = 0x2f;
    const fixed = expandNibbleAlpha(raw, true);
    expect(fixed[0]).toBe(0xff);
    expect(fixed[1]).toBe(0x22);
    const unfixed = new Uint8Array(2048);
    const row62 = 62 * 32;
    unfixed[row62] = 0x0a;
    const map = expandNibbleAlpha(unfixed, false);
    expect(map[62 * 64]).toBe(0xaa);
    expect(map[63 * 64]).toBe(0xaa);
    expect(map[62 * 64 + 63]).toBe(map[62 * 64 + 62]);
  });

  it('reads every layer even when the MCAL size field is short', () => {
    const header = new Uint8Array(128);
    const view = new DataView(header.buffer);
    const alpha = new Uint8Array(4096).fill(180);
    view.setUint32(0x28, alpha.length, true);
    const layers = new Writer();
    layers.u32(0);
    layers.zeros(12);
    layers.u32(1);
    layers.u32(0x100);
    layers.u32(0);
    layers.u32(0);
    const heights = new Writer();
    heights.zeros(145 * 4);
    const mcvt = encodeChunk('MCVT', heights.toUint8Array());
    const mcal = new Uint8Array(8 + alpha.length);
    mcal.set(new TextEncoder().encode('MCAL'), 0);
    new DataView(mcal.buffer).setUint32(4, 4, true);
    mcal.set(alpha, 8);
    const mcly = encodeChunk('MCLY', layers.toUint8Array());
    const mcnk = encodeChunk('MCNK', concat(header, mcvt, mcal, mcly));
    const mtex = encodeChunk('MTEX', concat(cString('grass.blp'), cString('rock.blp')));
    const tile = parseAdt(concat(encodeChunk('MVER', u32(18)), mtex, mcnk));
    const chunk = tile.chunks[0];
    expect(chunk?.layers).toHaveLength(2);
    expect(chunk?.texture).toBe('grass.blp');
    expect(tile.textures[1]).toBe('rock.blp');
    const maps = chunk ? alphasForChunk(chunk) : [];
    expect(maps[0]?.[0]).toBe(180);
    expect(maps[0]?.[4095]).toBe(180);
  });

  it('puts a chunk in its atlas cell', () => {
    const heights = new Float32Array(145);
    const meshed = meshFromChunks(
      [{ baseX: 0, baseY: 0, baseZ: 0, holes: 0, heights, texture: 'a', indexX: 1, indexY: 2 }],
      { atlas: true },
    );
    expect(meshed.mesh.uvs[0]).toBeCloseTo(1 / 16);
    expect(meshed.mesh.uvs[1]).toBeCloseTo(2 / 16);
    expect(meshed.textures).toEqual(['']);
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
  out.set(bytes, 0);
  return out;
};

const u32 = (value: number): Uint8Array => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
};
