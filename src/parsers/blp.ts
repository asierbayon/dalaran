import { Reader } from '../binary';

export type RgbaImage = {
  width: number;
  height: number;
  rgba: Uint8Array;
};

const rgb565 = (color: number): [number, number, number] => {
  const r = Math.round((((color >> 11) & 31) * 255) / 31);
  const g = Math.round((((color >> 5) & 63) * 255) / 63);
  const b = Math.round(((color & 31) * 255) / 31);
  return [r, g, b];
};

const writePixel = (
  out: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a: number,
): void => {
  if (x >= width || y >= height) {
    return;
  }
  const index = (y * width + x) * 4;
  out[index] = r;
  out[index + 1] = g;
  out[index + 2] = b;
  out[index + 3] = a;
};

const decodeDxt1 = (src: Uint8Array, width: number, height: number): Uint8Array => {
  const out = new Uint8Array(width * height * 4);
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  let offset = 0;
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      const c0 = view.getUint16(offset, true);
      const c1 = view.getUint16(offset + 2, true);
      const bits = view.getUint32(offset + 4, true);
      offset += 8;
      const color0 = rgb565(c0);
      const color1 = rgb565(c1);
      const colors: Array<[number, number, number, number]> = [
        [...color0, 255],
        [...color1, 255],
        [0, 0, 0, 255],
        [0, 0, 0, 0],
      ];
      if (c0 > c1) {
        colors[2] = [
          Math.round((2 * color0[0] + color1[0]) / 3),
          Math.round((2 * color0[1] + color1[1]) / 3),
          Math.round((2 * color0[2] + color1[2]) / 3),
          255,
        ];
        colors[3] = [
          Math.round((color0[0] + 2 * color1[0]) / 3),
          Math.round((color0[1] + 2 * color1[1]) / 3),
          Math.round((color0[2] + 2 * color1[2]) / 3),
          255,
        ];
      } else {
        colors[2] = [
          Math.round((color0[0] + color1[0]) / 2),
          Math.round((color0[1] + color1[1]) / 2),
          Math.round((color0[2] + color1[2]) / 2),
          255,
        ];
        colors[3] = [0, 0, 0, 0];
      }
      for (let py = 0; py < 4; py += 1) {
        for (let px = 0; px < 4; px += 1) {
          const code = (bits >> ((py * 4 + px) * 2)) & 3;
          const color = colors[code] ?? colors[0];
          writePixel(out, width, height, x + px, y + py, color[0], color[1], color[2], color[3]);
        }
      }
    }
  }
  return out;
};

const decodeDxt3 = (src: Uint8Array, width: number, height: number): Uint8Array => {
  const out = new Uint8Array(width * height * 4);
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  let offset = 0;
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      const alphaBits = view.getBigUint64(offset, true);
      const c0 = view.getUint16(offset + 8, true);
      const c1 = view.getUint16(offset + 10, true);
      const bits = view.getUint32(offset + 12, true);
      offset += 16;
      const color0 = rgb565(c0);
      const color1 = rgb565(c1);
      const colors: Array<[number, number, number]> = [
        color0,
        color1,
        [
          Math.round((2 * color0[0] + color1[0]) / 3),
          Math.round((2 * color0[1] + color1[1]) / 3),
          Math.round((2 * color0[2] + color1[2]) / 3),
        ],
        [
          Math.round((color0[0] + 2 * color1[0]) / 3),
          Math.round((color0[1] + 2 * color1[1]) / 3),
          Math.round((color0[2] + 2 * color1[2]) / 3),
        ],
      ];
      for (let py = 0; py < 4; py += 1) {
        for (let px = 0; px < 4; px += 1) {
          const code = (bits >> ((py * 4 + px) * 2)) & 3;
          const alphaNibble = Number((alphaBits >> BigInt((py * 4 + px) * 4)) & 0xfn);
          const alpha = alphaNibble * 17;
          const color = colors[code] ?? colors[0];
          writePixel(out, width, height, x + px, y + py, color[0], color[1], color[2], alpha);
        }
      }
    }
  }
  return out;
};

const decodeDxt5 = (src: Uint8Array, width: number, height: number): Uint8Array => {
  const out = new Uint8Array(width * height * 4);
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  let offset = 0;
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      const a0 = src[offset] ?? 0;
      const a1 = src[offset + 1] ?? 0;
      const alphaBits = view.getBigUint64(offset, true) >> 16n;
      const c0 = view.getUint16(offset + 8, true);
      const c1 = view.getUint16(offset + 10, true);
      const bits = view.getUint32(offset + 12, true);
      offset += 16;
      const alphas = [a0, a1, 0, 0, 0, 0, 0, 0];
      if (a0 > a1) {
        for (let i = 1; i <= 6; i += 1) {
          alphas[i + 1] = Math.round(((7 - i) * a0 + i * a1) / 7);
        }
      } else {
        for (let i = 1; i <= 4; i += 1) {
          alphas[i + 1] = Math.round(((5 - i) * a0 + i * a1) / 5);
        }
        alphas[6] = 0;
        alphas[7] = 255;
      }
      const color0 = rgb565(c0);
      const color1 = rgb565(c1);
      const colors: Array<[number, number, number]> = [
        color0,
        color1,
        [
          Math.round((2 * color0[0] + color1[0]) / 3),
          Math.round((2 * color0[1] + color1[1]) / 3),
          Math.round((2 * color0[2] + color1[2]) / 3),
        ],
        [
          Math.round((color0[0] + 2 * color1[0]) / 3),
          Math.round((color0[1] + 2 * color1[1]) / 3),
          Math.round((color0[2] + 2 * color1[2]) / 3),
        ],
      ];
      for (let py = 0; py < 4; py += 1) {
        for (let px = 0; px < 4; px += 1) {
          const code = (bits >> ((py * 4 + px) * 2)) & 3;
          const alphaCode = Number((alphaBits >> BigInt((py * 4 + px) * 3)) & 0x7n);
          const color = colors[code] ?? colors[0];
          writePixel(out, width, height, x + px, y + py, color[0], color[1], color[2], alphas[alphaCode] ?? 255);
        }
      }
    }
  }
  return out;
};

/** Decodes a BLP2 mip 0 into straight RGBA. Palette and DXT1/3/5 are supported. */
export const decodeBlp = (data: Uint8Array): RgbaImage => {
  const reader = new Reader(data);
  const magic = String.fromCharCode(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0);
  if (magic !== 'BLP2') {
    throw new Error(`Unsupported texture magic ${magic}`);
  }
  const encoding = reader.u8(8);
  const alphaSize = reader.u8(9);
  const pixelFormat = reader.u8(10);
  const width = reader.u32(12);
  const height = reader.u32(16);
  const mipOffset = reader.u32(20);
  const mipSize = reader.u32(20 + 64);
  if (width === 0 || height === 0 || mipOffset + mipSize > data.length) {
    throw new Error('BLP mip 0 is out of range');
  }
  const mip = data.subarray(mipOffset, mipOffset + mipSize);
  if (encoding === 1) {
    const palette = data.subarray(148, 148 + 1024);
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      const index = mip[i] ?? 0;
      const p = index * 4;
      rgba[i * 4] = palette[p + 2] ?? 0;
      rgba[i * 4 + 1] = palette[p + 1] ?? 0;
      rgba[i * 4 + 2] = palette[p] ?? 0;
      const alpha = palette[p + 3] ?? 255;
      rgba[i * 4 + 3] = alphaSize === 0 ? 255 : alpha;
    }
    return { width, height, rgba };
  }
  if (encoding === 2) {
    if (pixelFormat === 0) {
      return { width, height, rgba: decodeDxt1(mip, width, height) };
    }
    if (pixelFormat === 1) {
      return { width, height, rgba: decodeDxt3(mip, width, height) };
    }
    if (pixelFormat === 7) {
      return { width, height, rgba: decodeDxt5(mip, width, height) };
    }
    throw new Error(`Unsupported BLP DXT pixel format ${pixelFormat} (alpha ${alphaSize})`);
  }
  throw new Error(`Unsupported BLP encoding ${encoding}`);
};

export const fitImage = (image: RgbaImage, maxSize: number): RgbaImage => {
  if (image.width <= maxSize && image.height <= maxSize) {
    return image;
  }
  const scale = maxSize / Math.max(image.width, image.height);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const srcY = Math.min(image.height - 1, Math.floor((y * image.height) / height));
    for (let x = 0; x < width; x += 1) {
      const srcX = Math.min(image.width - 1, Math.floor((x * image.width) / width));
      const from = (srcY * image.width + srcX) * 4;
      const to = (y * width + x) * 4;
      rgba[to] = image.rgba[from] ?? 0;
      rgba[to + 1] = image.rgba[from + 1] ?? 0;
      rgba[to + 2] = image.rgba[from + 2] ?? 0;
      rgba[to + 3] = image.rgba[from + 3] ?? 255;
    }
  }
  return { width, height, rgba };
};
