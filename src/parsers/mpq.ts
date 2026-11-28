import fs from 'node:fs';
import zlib from 'node:zlib';
import bz2 from 'bz2';
import { explode } from 'node-pkware/simple';

/**
 * MPQ v1 reader for Wrath 3.3.5a archives.
 * Hashing and the table cipher follow the StormLib / MPQ specification.
 * Sector compression implemented here is zlib, PKWARE DCL, and bzip2, including
 * combinations, in StormLib's decompress order. Huffman, ADPCM, sparse, and
 * LZMA throw a named error.
 */

const HASH_TABLE_OFFSET = 0x000;
const HASH_NAME_A = 0x100;
const HASH_NAME_B = 0x200;
const HASH_FILE_KEY = 0x300;

const FILE_IMPLODE = 0x00000100;
const FILE_COMPRESS = 0x00000200;
const FILE_ENCRYPTED = 0x00010000;
const FILE_FIX_KEY = 0x00020000;
const FILE_PATCH = 0x00100000;
const FILE_SINGLE_UNIT = 0x01000000;
const FILE_DELETE = 0x02000000;
const FILE_SECTOR_CRC = 0x04000000;
const FILE_EXISTS = 0x80000000;

const EMPTY = 0xffffffff;
const DELETED = 0xfffffffe;

let cryptTable: Uint32Array | null = null;

export const getCryptTable = (): Uint32Array => {
  if (cryptTable) {
    return cryptTable;
  }
  const table = new Uint32Array(0x500);
  let seed = 0x00100001;
  for (let index1 = 0; index1 < 0x100; index1 += 1) {
    let index2 = index1;
    for (let i = 0; i < 5; i += 1) {
      seed = (seed * 125 + 3) % 0x2aaaab;
      const temp1 = (seed & 0xffff) << 0x10;
      seed = (seed * 125 + 3) % 0x2aaaab;
      const temp2 = seed & 0xffff;
      table[index2] = (temp1 | temp2) >>> 0;
      index2 += 0x100;
    }
  }
  cryptTable = table;
  return table;
};

const upperAscii = (code: number): number => {
  if (code >= 0x61 && code <= 0x7a) {
    return code - 0x20;
  }
  return code;
};

export const hashString = (value: string, hashType: number): number => {
  const table = getCryptTable();
  let seed1 = 0x7fed7fed;
  let seed2 = 0xeeeeeeee;
  for (let i = 0; i < value.length; i += 1) {
    const ch = upperAscii(value.charCodeAt(i));
    seed1 = (table[hashType + ch] ^ ((seed1 + seed2) >>> 0)) >>> 0;
    seed2 = (ch + seed1 + seed2 + ((seed2 << 5) >>> 0) + 3) >>> 0;
  }
  return seed1 >>> 0;
};

const nextKey = (key: number): number => {
  const notShift = ((~key >>> 0) << 21) >>> 0;
  return ((((notShift + 0x11111111) >>> 0) | (key >>> 11)) >>> 0);
};

export const decryptBlock = (words: Uint32Array, key: number): void => {
  const table = getCryptTable();
  let key1 = key >>> 0;
  let key2 = 0xeeeeeeee;
  for (let i = 0; i < words.length; i += 1) {
    key2 = (key2 + table[0x400 + (key1 & 0xff)]) >>> 0;
    const plain = (words[i] ^ ((key1 + key2) >>> 0)) >>> 0;
    key1 = nextKey(key1);
    key2 = (plain + key2 + ((key2 << 5) >>> 0) + 3) >>> 0;
    words[i] = plain;
  }
};

export const encryptBlock = (words: Uint32Array, key: number): void => {
  const table = getCryptTable();
  let key1 = key >>> 0;
  let key2 = 0xeeeeeeee;
  for (let i = 0; i < words.length; i += 1) {
    key2 = (key2 + table[0x400 + (key1 & 0xff)]) >>> 0;
    const plain = words[i] >>> 0;
    words[i] = (plain ^ ((key1 + key2) >>> 0)) >>> 0;
    key1 = nextKey(key1);
    key2 = (plain + key2 + ((key2 << 5) >>> 0) + 3) >>> 0;
  }
};

export const normalizeArchivePath = (filePath: string): string => {
  return filePath.replace(/\//g, '\\').replace(/^\\+/, '');
};

const fileNameOf = (filePath: string): string => {
  const normalized = normalizeArchivePath(filePath);
  const slash = normalized.lastIndexOf('\\');
  if (slash === -1) {
    return normalized;
  }
  return normalized.slice(slash + 1);
};

export type RandomAccess = {
  size: number;
  readAt: (position: number, length: number) => Uint8Array;
  close?: () => void;
};

type HashEntry = {
  hashA: number;
  hashB: number;
  locale: number;
  platform: number;
  blockIndex: number;
};

type BlockEntry = {
  filePos: number;
  compressedSize: number;
  uncompressedSize: number;
  flags: number;
};

export class MpqArchive {
  private constructor(
    private readonly source: RandomAccess,
    private readonly headerOffset: number,
    private readonly sectorShift: number,
    private readonly hashes: HashEntry[],
    private readonly blocks: BlockEntry[],
  ) {}

  static open(source: RandomAccess): MpqArchive {
    const headerOffset = findHeader(source);
    const header = readExact(source, headerOffset, 32);
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    const version = view.getUint16(12, true);
    if (version > 1) {
      throw new Error(`Unsupported MPQ version ${version}`);
    }
    const sectorShift = view.getUint16(14, true);
    const hashPos = view.getUint32(16, true);
    const blockPos = view.getUint32(20, true);
    const hashCount = view.getUint32(24, true);
    const blockCount = view.getUint32(28, true);
    const hashBytes = copyBytes(readExact(source, headerOffset + hashPos, hashCount * 16));
    const hashWords = new Uint32Array(hashBytes.buffer, hashBytes.byteOffset, hashCount * 4);
    decryptBlock(hashWords, hashString('(hash table)', HASH_FILE_KEY));
    const hashes: HashEntry[] = [];
    const hashView = new DataView(hashWords.buffer, hashWords.byteOffset, hashWords.byteLength);
    for (let i = 0; i < hashCount; i += 1) {
      const base = i * 16;
      hashes.push({
        hashA: hashView.getUint32(base, true),
        hashB: hashView.getUint32(base + 4, true),
        locale: hashView.getUint16(base + 8, true),
        platform: hashView.getUint16(base + 10, true),
        blockIndex: hashView.getUint32(base + 12, true),
      });
    }
    const blockBytes = copyBytes(readExact(source, headerOffset + blockPos, blockCount * 16));
    const blockWords = new Uint32Array(blockBytes.buffer, blockBytes.byteOffset, blockCount * 4);
    decryptBlock(blockWords, hashString('(block table)', HASH_FILE_KEY));
    const blocks: BlockEntry[] = [];
    const blockView = new DataView(blockWords.buffer, blockWords.byteOffset, blockWords.byteLength);
    for (let i = 0; i < blockCount; i += 1) {
      const base = i * 16;
      blocks.push({
        filePos: blockView.getUint32(base, true),
        compressedSize: blockView.getUint32(base + 4, true),
        uncompressedSize: blockView.getUint32(base + 8, true),
        flags: blockView.getUint32(base + 12, true),
      });
    }
    return new MpqArchive(source, headerOffset, sectorShift, hashes, blocks);
  }

  close(): void {
    this.source.close?.();
  }

  read(filePath: string): Uint8Array | null {
    const entry = this.find(filePath);
    if (!entry) {
      return null;
    }
    const block = this.blocks[entry.blockIndex];
    if (!block || (block.flags & FILE_EXISTS) === 0 || (block.flags & FILE_DELETE) !== 0) {
      return null;
    }
    return this.readBlock(block, filePath);
  }

  private find(filePath: string): HashEntry | null {
    const name = normalizeArchivePath(filePath);
    const hashA = hashString(name, HASH_NAME_A);
    const hashB = hashString(name, HASH_NAME_B);
    const start = hashString(name, HASH_TABLE_OFFSET) & (this.hashes.length - 1);
    let best: HashEntry | null = null;
    for (let step = 0; step < this.hashes.length; step += 1) {
      const entry = this.hashes[(start + step) & (this.hashes.length - 1)];
      if (!entry || entry.blockIndex === EMPTY) {
        return best;
      }
      if (entry.blockIndex === DELETED) {
        continue;
      }
      if (entry.hashA === hashA && entry.hashB === hashB) {
        if (entry.locale === 0) {
          return entry;
        }
        best = entry;
      }
    }
    return best;
  }

  private readBlock(block: BlockEntry, filePath: string): Uint8Array {
    const base = this.headerOffset + block.filePos;
    let key = 0;
    if ((block.flags & FILE_ENCRYPTED) !== 0) {
      key = hashString(fileNameOf(filePath), HASH_FILE_KEY);
      if ((block.flags & FILE_FIX_KEY) !== 0) {
        key = ((key + block.filePos) ^ block.uncompressedSize) >>> 0;
      }
    }
    if ((block.flags & FILE_PATCH) !== 0) {
      const probe = readExact(this.source, base, Math.min(4, block.compressedSize));
      if (probe[0] === 0x50 && probe[1] === 0x54 && probe[2] === 0x43 && probe[3] === 0x48) {
        throw new Error(`MPQ binary patch files are not supported (${filePath})`);
      }
    }
    if ((block.flags & FILE_SINGLE_UNIT) !== 0 && (block.flags & FILE_COMPRESS) !== 0) {
      let data = copyBytes(readExact(this.source, base, block.compressedSize));
      if ((block.flags & FILE_ENCRYPTED) !== 0) {
        data = decryptBytes(data, key);
      }
      return decompressSector(data, block.uncompressedSize, filePath);
    }
    if ((block.flags & FILE_SINGLE_UNIT) !== 0 && (block.flags & FILE_IMPLODE) !== 0) {
      let data = copyBytes(readExact(this.source, base, block.compressedSize));
      if ((block.flags & FILE_ENCRYPTED) !== 0) {
        data = decryptBytes(data, key);
      }
      return explodePkware(data, filePath);
    }
    if ((block.flags & FILE_COMPRESS) !== 0) {
      return this.readSectors(block, base, key, filePath);
    }
    if ((block.flags & FILE_IMPLODE) !== 0) {
      return this.readSectors(block, base, key, filePath, true);
    }
    let stored = copyBytes(readExact(this.source, base, block.uncompressedSize));
    if ((block.flags & FILE_ENCRYPTED) !== 0) {
      stored = decryptBytes(stored, key);
    }
    return stored;
  }

  private readSectors(block: BlockEntry, base: number, key: number, filePath: string, implode = false): Uint8Array {
    const sectorSize = 512 << this.sectorShift;
    const sectorCount = Math.max(1, Math.ceil(block.uncompressedSize / sectorSize));
    const extra = (block.flags & FILE_SECTOR_CRC) !== 0 ? 1 : 0;
    const tableBytes = (sectorCount + 1 + extra) * 4;
    let table = copyBytes(readExact(this.source, base, tableBytes));
    if ((block.flags & FILE_ENCRYPTED) !== 0) {
      table = decryptBytes(table, (key - 1) >>> 0);
    }
    const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
    const out = new Uint8Array(block.uncompressedSize);
    let written = 0;
    for (let i = 0; i < sectorCount; i += 1) {
      const start = view.getUint32(i * 4, true);
      const end = view.getUint32((i + 1) * 4, true);
      if (end < start || base + end > this.source.size + 1) {
        throw new Error(`Broken sector table in ${filePath}`);
      }
      let sector = copyBytes(readExact(this.source, base + start, end - start));
      if ((block.flags & FILE_ENCRYPTED) !== 0) {
        sector = decryptBytes(sector, (key + i) >>> 0);
      }
      const expected = Math.min(sectorSize, block.uncompressedSize - written);
      const plain = sector.length === expected
        ? sector
        : implode
          ? explodePkware(sector, filePath)
          : decompressSector(sector, expected, filePath);
      out.set(plain.subarray(0, expected), written);
      written += Math.min(plain.length, expected);
    }
    return out;
  }
}

const decryptBytes = (data: Uint8Array, key: number): Uint8Array => {
  const words = new Uint32Array(Math.ceil(data.length / 4));
  const padded = new Uint8Array(words.buffer);
  padded.set(data);
  decryptBlock(words, key);
  return padded.subarray(0, data.length);
};

type CompressionStep = {
  mask: number;
  name: string;
  run: ((payload: Uint8Array, filePath: string) => Uint8Array) | null;
};

const COMPRESSION_ORDER: CompressionStep[] = [
  { mask: 0x10, name: 'bzip2', run: (payload) => bunzip(payload) },
  { mask: 0x08, name: 'pkware', run: (payload, filePath) => explodePkware(payload, filePath) },
  { mask: 0x02, name: 'zlib', run: (payload, filePath) => inflate(payload, filePath) },
  { mask: 0x01, name: 'Huffman', run: null },
  { mask: 0x80, name: 'ADPCM stereo', run: null },
  { mask: 0x40, name: 'ADPCM mono', run: null },
  { mask: 0x20, name: 'sparse', run: null },
];

const KNOWN_COMPRESSION = COMPRESSION_ORDER.reduce((mask, step) => mask | step.mask, 0);

/**
 * One compressed sector. The first byte is the method mask, except 0x12 which
 * is LZMA (a Cataclysm value, not a bit combination). Multiple bits are undone
 * in StormLib's fixed order.
 */
export const decompressSector = (data: Uint8Array, expected: number, filePath: string): Uint8Array => {
  if (data.length === 0) {
    return new Uint8Array(expected);
  }
  const method = data[0] ?? 0;
  if (method === 0x12) {
    throw new Error(`MPQ LZMA (0x12) is not a 3.3.5a method and is not implemented (${filePath})`);
  }
  if ((method & ~KNOWN_COMPRESSION) !== 0) {
    throw new Error(`Unsupported MPQ compression 0x${method.toString(16)} in ${filePath}`);
  }
  let payload = data.subarray(1);
  for (const step of COMPRESSION_ORDER) {
    if ((method & step.mask) === 0) {
      continue;
    }
    if (!step.run) {
      throw new Error(`MPQ ${step.name} compression (0x${step.mask.toString(16)}) is not implemented (${filePath})`);
    }
    payload = step.run(payload, filePath);
  }
  return payload;
};

const explodePkware = (payload: Uint8Array, filePath: string): Uint8Array => {
  try {
    const exploded = explode(payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength));
    return new Uint8Array(exploded);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'explode failed';
    throw new Error(`Failed to explode PKWARE data in ${filePath}: ${message}`);
  }
};

const bunzip = (payload: Uint8Array): Uint8Array => {
  const opened = bz2.decompress(payload);
  return opened instanceof Uint8Array ? opened : new Uint8Array(opened);
};

const inflate = (payload: Uint8Array, filePath: string): Uint8Array => {
  try {
    const inflated = zlib.inflateSync(payload);
    return new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
  } catch {
    try {
      const inflated = zlib.inflateRawSync(payload);
      return new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'inflate failed';
      throw new Error(`Failed to inflate ${filePath}: ${message}`);
    }
  }
};

const findHeader = (source: RandomAccess): number => {
  const window = readExact(source, 0, Math.min(source.size, 4096));
  if (window[0] === 0x4d && window[1] === 0x50 && window[2] === 0x51 && window[3] === 0x1a) {
    return 0;
  }
  for (let offset = 0; offset + 4 <= window.length; offset += 4) {
    if (window[offset] === 0x4d && window[offset + 1] === 0x50 && window[offset + 2] === 0x51 && window[offset + 3] === 0x1a) {
      return offset;
    }
  }
  throw new Error('MPQ header not found');
};

const readExact = (source: RandomAccess, position: number, length: number): Uint8Array => {
  if (length < 0 || position < 0 || position + length > source.size) {
    throw new Error(`Read out of range (${position}+${length} of ${source.size})`);
  }
  const bytes = source.readAt(position, length);
  if (bytes.length < length) {
    throw new Error(`Short read at ${position}`);
  }
  return bytes;
};

const copyBytes = (data: Uint8Array): Uint8Array => {
  const copy = new Uint8Array(data.length);
  copy.set(data);
  return copy;
};

export const openMpqFile = (filePath: string): MpqArchive => {
  const fd = fs.openSync(filePath, 'r');
  const size = fs.fstatSync(fd).size;
  return MpqArchive.open({
    size,
    readAt: (position, length) => {
      const buf = Buffer.alloc(length);
      const got = fs.readSync(fd, buf, 0, length, position);
      return got === length ? buf : buf.subarray(0, got);
    },
    close: () => {
      fs.closeSync(fd);
    },
  });
};

export const openMpqBytes = (data: Uint8Array): MpqArchive => {
  return MpqArchive.open({
    size: data.length,
    readAt: (position, length) => data.subarray(position, position + length),
  });
};

export type ArchiveFile = {
  path: string;
  data: Uint8Array;
  compress?: boolean;
  /** On-disk bytes, including the method mask. Used to test compressors other than zlib. */
  stored?: Uint8Array;
  /** FILE_IMPLODE, with no method byte. `stored` is raw PKWARE. */
  implode?: boolean;
};

/** Builds a v1 MPQ with encrypted hash and block tables. Used by tests and fixtures. */
export const writeMpq = (files: ArchiveFile[], sectorShift = 3): Uint8Array => {
  const hashCount = Math.max(16, nextPow2(files.length * 4));
  const headerSize = 32;
  const payloads: Uint8Array[] = [];
  let cursor = headerSize;
  const blocks: BlockEntry[] = [];
  for (const file of files) {
    const compress = file.compress !== false && !file.stored;
    const stored = file.stored ?? (compress ? compressWhole(file.data) : file.data);
    const flags = file.stored
      ? FILE_EXISTS | (file.implode ? FILE_IMPLODE | FILE_SINGLE_UNIT : FILE_COMPRESS | FILE_SINGLE_UNIT)
      : FILE_EXISTS | (compress ? FILE_COMPRESS | FILE_SINGLE_UNIT : 0);
    payloads.push(stored);
    blocks.push({
      filePos: cursor,
      compressedSize: stored.length,
      uncompressedSize: file.data.length,
      flags,
    });
    cursor += stored.length;
  }
  const hashPos = cursor;
  const hashBytes = new Uint8Array(hashCount * 16);
  const hashView = new DataView(hashBytes.buffer);
  for (let i = 0; i < hashCount; i += 1) {
    hashView.setUint32(i * 16, EMPTY, true);
    hashView.setUint32(i * 16 + 4, EMPTY, true);
    hashView.setUint16(i * 16 + 8, 0xffff, true);
    hashView.setUint16(i * 16 + 10, 0xffff, true);
    hashView.setUint32(i * 16 + 12, EMPTY, true);
  }
  files.forEach((file, index) => {
    const name = normalizeArchivePath(file.path);
    const hashA = hashString(name, HASH_NAME_A);
    const hashB = hashString(name, HASH_NAME_B);
    let slot = hashString(name, HASH_TABLE_OFFSET) & (hashCount - 1);
    for (let step = 0; step < hashCount; step += 1) {
      const at = (slot + step) & (hashCount - 1);
      if (hashView.getUint32(at * 16 + 12, true) === EMPTY) {
        hashView.setUint32(at * 16, hashA, true);
        hashView.setUint32(at * 16 + 4, hashB, true);
        hashView.setUint16(at * 16 + 8, 0, true);
        hashView.setUint16(at * 16 + 10, 0, true);
        hashView.setUint32(at * 16 + 12, index, true);
        return;
      }
    }
    throw new Error(`Hash table full while writing ${file.path}`);
  });
  const hashWords = new Uint32Array(hashBytes.buffer);
  encryptBlock(hashWords, hashString('(hash table)', HASH_FILE_KEY));
  cursor += hashBytes.length;
  const blockPos = cursor;
  const blockBytes = new Uint8Array(blocks.length * 16);
  const blockView = new DataView(blockBytes.buffer);
  blocks.forEach((block, index) => {
    const base = index * 16;
    blockView.setUint32(base, block.filePos, true);
    blockView.setUint32(base + 4, block.compressedSize, true);
    blockView.setUint32(base + 8, block.uncompressedSize, true);
    blockView.setUint32(base + 12, block.flags, true);
  });
  encryptBlock(new Uint32Array(blockBytes.buffer), hashString('(block table)', HASH_FILE_KEY));
  cursor += blockBytes.length;
  const out = new Uint8Array(cursor);
  const header = new DataView(out.buffer);
  out[0] = 0x4d;
  out[1] = 0x50;
  out[2] = 0x51;
  out[3] = 0x1a;
  header.setUint32(4, 32, true);
  header.setUint32(8, cursor, true);
  header.setUint16(12, 0, true);
  header.setUint16(14, sectorShift, true);
  header.setUint32(16, hashPos, true);
  header.setUint32(20, blockPos, true);
  header.setUint32(24, hashCount, true);
  header.setUint32(28, blocks.length, true);
  let offset = headerSize;
  for (const payload of payloads) {
    out.set(payload, offset);
    offset += payload.length;
  }
  out.set(new Uint8Array(hashWords.buffer), offset);
  offset += hashBytes.length;
  out.set(blockBytes, offset);
  return out;
};

const compressWhole = (data: Uint8Array): Uint8Array => {
  const deflated = zlib.deflateSync(data);
  const out = new Uint8Array(1 + deflated.length);
  out[0] = 0x02;
  out.set(deflated, 1);
  return out;
};

const nextPow2 = (value: number): number => {
  let n = 1;
  while (n < value) {
    n <<= 1;
  }
  return n;
};

export const MPQ_HASH_FILE_KEY = HASH_FILE_KEY;
