import type { RgbaImage } from './parsers/blp';
import type { AdtLayer, MapChunk } from './parsers/adt';

const ALPHA_EDGE = 64;
const ALPHA_PIXELS = ALPHA_EDGE * ALPHA_EDGE;
const USE_ALPHA = 0x100;
const COMPRESSED = 0x200;
export const MCNK_DO_NOT_FIX_ALPHA = 0x8000;

const FALLBACK: [number, number, number, number] = [107, 122, 92, 255];

/** Northrend splat: extra layers are weights, and the base weight is whatever is left. */
export const blendWeights = (alphas: readonly number[]): { base: number; layers: number[] } => {
  let used = 0;
  const layers: number[] = [];
  for (const alpha of alphas) {
    const weight = Math.min(1, Math.max(0, alpha));
    layers.push(weight);
    used += weight;
  }
  return { base: Math.max(0, 1 - used), layers };
};

export const decompressAlpha = (data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(ALPHA_PIXELS);
  let input = 0;
  let output = 0;
  while (output < ALPHA_PIXELS && input < data.length) {
    const control = data[input] ?? 0;
    input += 1;
    const fill = (control & 0x80) !== 0;
    const count = control & 0x7f;
    for (let i = 0; i < count && output < ALPHA_PIXELS; i += 1) {
      out[output] = data[input] ?? 0;
      output += 1;
      if (!fill) {
        input += 1;
      }
    }
    if (fill) {
      input += 1;
    }
  }
  return out;
};

const nibbleToByte = (nibble: number): number => {
  const value = nibble & 0x0f;
  return value | (value << 4);
};

/** 2048-byte 4-bit map. Low nibble is the first pixel. Unfixed maps are 63×63. */
export const expandNibbleAlpha = (data: Uint8Array, doNotFix: boolean): Uint8Array => {
  const out = new Uint8Array(ALPHA_PIXELS);
  if (doNotFix) {
    let pixel = 0;
    for (let i = 0; i < data.length && pixel < ALPHA_PIXELS; i += 1) {
      const byte = data[i] ?? 0;
      out[pixel] = nibbleToByte(byte);
      pixel += 1;
      if (pixel < ALPHA_PIXELS) {
        out[pixel] = nibbleToByte(byte >> 4);
        pixel += 1;
      }
    }
    return out;
  }
  for (let row = 0; row < 63; row += 1) {
    for (let col = 0; col < 64; col += 1) {
      const nibbleIndex = row * 64 + col;
      const byte = data[nibbleIndex >> 1] ?? 0;
      const value = (nibbleIndex & 1) === 0 ? byte & 0x0f : byte >> 4;
      if (col < 63) {
        out[row * ALPHA_EDGE + col] = nibbleToByte(value);
      }
    }
  }
  for (let col = 0; col < 63; col += 1) {
    out[63 * ALPHA_EDGE + col] = out[62 * ALPHA_EDGE + col] ?? 0;
  }
  for (let row = 0; row < 64; row += 1) {
    out[row * ALPHA_EDGE + 63] = out[row * ALPHA_EDGE + 62] ?? 0;
  }
  return out;
};

export const decodeLayerAlpha = (
  alpha: Uint8Array,
  layer: AdtLayer,
  nextOffset: number,
  doNotFix: boolean,
): Uint8Array => {
  if ((layer.flags & USE_ALPHA) === 0) {
    return new Uint8Array(ALPHA_PIXELS);
  }
  const end = Math.max(layer.alphaOffset, Math.min(alpha.length, nextOffset));
  const slice = alpha.subarray(layer.alphaOffset, end);
  if ((layer.flags & COMPRESSED) !== 0) {
    return decompressAlpha(slice);
  }
  if (slice.length >= ALPHA_PIXELS) {
    return slice.subarray(0, ALPHA_PIXELS);
  }
  return expandNibbleAlpha(slice, doNotFix);
};

export const alphasForChunk = (chunk: MapChunk): Uint8Array[] => {
  const maps: Uint8Array[] = [];
  const doNotFix = (chunk.flags & MCNK_DO_NOT_FIX_ALPHA) !== 0;
  for (let i = 1; i < chunk.layers.length; i += 1) {
    const layer = chunk.layers[i];
    if (!layer) {
      continue;
    }
    const next = chunk.layers[i + 1]?.alphaOffset ?? chunk.alpha.length;
    maps.push(decodeLayerAlpha(chunk.alpha, layer, next, doNotFix));
  }
  return maps;
};

const sampleImage = (image: RgbaImage, u: number, v: number): [number, number, number, number] => {
  const wrappedU = u - Math.floor(u);
  const wrappedV = v - Math.floor(v);
  const x = Math.min(image.width - 1, Math.floor(wrappedU * image.width));
  const y = Math.min(image.height - 1, Math.floor(wrappedV * image.height));
  const index = (y * image.width + x) * 4;
  return [
    image.rgba[index] ?? 0,
    image.rgba[index + 1] ?? 0,
    image.rgba[index + 2] ?? 0,
    image.rgba[index + 3] ?? 255,
  ];
};

export const blendChunk = (
  layers: Array<RgbaImage | null>,
  alphas: Uint8Array[],
  size: number,
): RgbaImage => {
  const rgba = new Uint8Array(size * size * 4);
  const base = layers[0] ?? null;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const alphaX = Math.min(ALPHA_EDGE - 1, Math.floor(u * ALPHA_EDGE));
      const alphaY = Math.min(ALPHA_EDGE - 1, Math.floor(v * ALPHA_EDGE));
      const alphaIndex = alphaY * ALPHA_EDGE + alphaX;
      const weights: number[] = [];
      for (const map of alphas) {
        weights.push((map[alphaIndex] ?? 0) / 255);
      }
      const mixed = blendWeights(weights);
      const baseSample = base ? sampleImage(base, u, v) : FALLBACK;
      let red = baseSample[0] * mixed.base;
      let green = baseSample[1] * mixed.base;
      let blue = baseSample[2] * mixed.base;
      let alpha = baseSample[3] * mixed.base;
      for (let layer = 0; layer < mixed.layers.length; layer += 1) {
        const weight = mixed.layers[layer] ?? 0;
        const image = layers[layer + 1] ?? null;
        const sample = image ? sampleImage(image, u, v) : FALLBACK;
        red += sample[0] * weight;
        green += sample[1] * weight;
        blue += sample[2] * weight;
        alpha += sample[3] * weight;
      }
      const pixel = (y * size + x) * 4;
      rgba[pixel] = Math.round(Math.min(255, red));
      rgba[pixel + 1] = Math.round(Math.min(255, green));
      rgba[pixel + 2] = Math.round(Math.min(255, blue));
      rgba[pixel + 3] = Math.round(Math.min(255, alpha));
    }
  }
  return { width: size, height: size, rgba };
};

export type AtlasChunk = {
  indexX: number;
  indexY: number;
  layers: Array<RgbaImage | null>;
  alphas: Uint8Array[];
};

/** One texture for the tile. Chunk (x, y) occupies cell (x, y) of a 16×16 grid. */
export const bakeTileAtlas = (chunks: AtlasChunk[], chunkPixels: number): RgbaImage => {
  const edge = chunkPixels * 16;
  const rgba = new Uint8Array(edge * edge * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = FALLBACK[0];
    rgba[i + 1] = FALLBACK[1];
    rgba[i + 2] = FALLBACK[2];
    rgba[i + 3] = FALLBACK[3];
  }
  for (const chunk of chunks) {
    const blended = blendChunk(chunk.layers, chunk.alphas, chunkPixels);
    const cellX = Math.min(15, Math.max(0, chunk.indexX));
    const cellY = Math.min(15, Math.max(0, chunk.indexY));
    for (let y = 0; y < chunkPixels; y += 1) {
      const dest = ((cellY * chunkPixels + y) * edge + cellX * chunkPixels) * 4;
      const source = y * chunkPixels * 4;
      rgba.set(blended.rgba.subarray(source, source + chunkPixels * 4), dest);
    }
  }
  return { width: edge, height: edge, rgba };
};
