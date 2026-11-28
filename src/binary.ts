export class Reader {
  readonly view: DataView;

  constructor(readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  get length(): number {
    return this.data.length;
  }

  u8(offset: number): number {
    return this.data[offset] ?? 0;
  }

  u16(offset: number): number {
    return this.view.getUint16(offset, true);
  }

  i16(offset: number): number {
    return this.view.getInt16(offset, true);
  }

  u32(offset: number): number {
    return this.view.getUint32(offset, true);
  }

  f32(offset: number): number {
    return this.view.getFloat32(offset, true);
  }

  cString(offset: number): string {
    let end = offset;
    while (end < this.data.length && this.data[end] !== 0) {
      end += 1;
    }
    return new TextDecoder('utf-8').decode(this.data.subarray(offset, end));
  }
}

export type Chunk = {
  magic: string;
  data: Uint8Array;
};

export const readChunks = (data: Uint8Array): Chunk[] => {
  const reader = new Reader(data);
  const chunks: Chunk[] = [];
  let offset = 0;
  while (offset + 8 <= data.length) {
    const magic = String.fromCharCode(
      data[offset] ?? 0,
      data[offset + 1] ?? 0,
      data[offset + 2] ?? 0,
      data[offset + 3] ?? 0,
    );
    const size = reader.u32(offset + 4);
    const start = offset + 8;
    const end = start + size;
    if (end > data.length) {
      break;
    }
    chunks.push({ magic, data: data.subarray(start, end) });
    offset = end;
  }
  return chunks;
};

export const chunkByMagic = (chunks: Chunk[], magic: string): Chunk | null => {
  for (const chunk of chunks) {
    if (chunk.magic === magic) {
      return chunk;
    }
  }
  return null;
};

export const concatBytes = (parts: Uint8Array[]): Uint8Array => {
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

export const encodeChunk = (magic: string, payload: Uint8Array): Uint8Array => {
  const out = new Uint8Array(8 + payload.length);
  out[0] = magic.charCodeAt(0);
  out[1] = magic.charCodeAt(1);
  out[2] = magic.charCodeAt(2);
  out[3] = magic.charCodeAt(3);
  new DataView(out.buffer).setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
};

export class Writer {
  private readonly parts: Uint8Array[] = [];

  u8(value: number): void {
    this.parts.push(Uint8Array.of(value & 0xff));
  }

  u16(value: number): void {
    const bytes = new Uint8Array(2);
    new DataView(bytes.buffer).setUint16(0, value, true);
    this.parts.push(bytes);
  }

  u32(value: number): void {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value, true);
    this.parts.push(bytes);
  }

  f32(value: number): void {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setFloat32(0, value, true);
    this.parts.push(bytes);
  }

  bytes(value: Uint8Array): void {
    this.parts.push(value);
  }

  cString(value: string): void {
    this.bytes(new TextEncoder().encode(value));
    this.u8(0);
  }

  zeros(count: number): void {
    this.parts.push(new Uint8Array(count));
  }

  toUint8Array(): Uint8Array {
    return concatBytes(this.parts);
  }
}
