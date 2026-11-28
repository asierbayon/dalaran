import { Reader, chunkByMagic, readChunks } from '../binary';
import type { BlendMode } from '../manifest';

export type Vec3 = [number, number, number];

export type WmoMaterial = {
  flags: number;
  shader: number;
  blendMode: number;
  texture: string | null;
  texture2: string | null;
  texture3: string | null;
  twoSided: boolean;
  unlit: boolean;
  blend: BlendMode;
  clampS: boolean;
  clampT: boolean;
};

export type WmoDoodadSet = {
  name: string;
  startIndex: number;
  count: number;
};

export type WmoDoodad = {
  path: string;
  position: Vec3;
  quaternion: [number, number, number, number];
  scale: number;
};

export type WmoBatch = {
  indexStart: number;
  indexCount: number;
  materialId: number;
};

export type WmoGroup = {
  flags: number;
  vertices: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  /** Second MOTV set. Null when the group has one UV set. */
  uvs2: Float32Array | null;
  colors: Uint8Array | null;
  /** Second MOCV alpha, 0–255, one byte per vertex. Used to mix texture stages. */
  blendWeights: Uint8Array | null;
  indices: Uint16Array;
  /** One flag byte per triangle. materialId 0xFF is collision-only. */
  triangleFlags: Uint8Array;
  triangleMaterials: Uint8Array;
  batches: WmoBatch[];
};

export type WmoRoot = {
  groupCount: number;
  materials: WmoMaterial[];
  doodadSets: WmoDoodadSet[];
  doodads: WmoDoodad[];
  boundingBox: { min: Vec3; max: Vec3 };
};

const F_UNLIT = 0x01;
const F_UNCULLED = 0x04;
const F_CLAMP_S = 0x40;
const F_CLAMP_T = 0x80;

const blendFromMode = (mode: number): BlendMode => {
  if (mode === 1) {
    return 'cutout';
  }
  if (mode === 2) {
    return 'blend';
  }
  if (mode >= 3) {
    return 'add';
  }
  return 'opaque';
};

const readName = (block: Uint8Array, offset: number): string => {
  if (offset >= block.length) {
    return '';
  }
  return new Reader(block).cString(offset);
};

export const parseWmoRoot = (data: Uint8Array): WmoRoot => {
  const chunks = readChunks(data);
  const mohd = chunkByMagic(chunks, 'MOHD');
  const motx = chunkByMagic(chunks, 'MOTX');
  const momt = chunkByMagic(chunks, 'MOMT');
  const mods = chunkByMagic(chunks, 'MODS');
  const modn = chunkByMagic(chunks, 'MODN');
  const modd = chunkByMagic(chunks, 'MODD');
  if (!mohd || mohd.data.length < 64) {
    throw new Error('WMO root is missing MOHD');
  }
  const header = new Reader(mohd.data);
  const groupCount = header.u32(4);
  const textures = motx?.data ?? new Uint8Array();
  const materials: WmoMaterial[] = [];
  if (momt) {
    const reader = new Reader(momt.data);
    for (let offset = 0; offset + 64 <= momt.data.length; offset += 64) {
      const flags = reader.u32(offset);
      const shader = reader.u32(offset + 4);
      const blendMode = reader.u32(offset + 8);
      const textureOffset = reader.u32(offset + 12);
      const texture2Offset = reader.u32(offset + 0x18);
      const texture3Offset = reader.u32(offset + 0x24);
      const texture = readName(textures, textureOffset);
      const texture2 = readName(textures, texture2Offset);
      const texture3 = readName(textures, texture3Offset);
      materials.push({
        flags,
        shader,
        blendMode,
        texture: texture.length > 0 ? texture : null,
        texture2: texture2.length > 0 ? texture2 : null,
        texture3: texture3.length > 0 ? texture3 : null,
        twoSided: (flags & F_UNCULLED) !== 0,
        unlit: (flags & F_UNLIT) !== 0,
        blend: blendFromMode(blendMode),
        clampS: (flags & F_CLAMP_S) !== 0,
        clampT: (flags & F_CLAMP_T) !== 0,
      });
    }
  }
  const doodadSets: WmoDoodadSet[] = [];
  if (mods) {
    const reader = new Reader(mods.data);
    for (let offset = 0; offset + 32 <= mods.data.length; offset += 32) {
      doodadSets.push({
        name: reader.cString(offset),
        startIndex: reader.u32(offset + 0x14),
        count: reader.u32(offset + 0x18),
      });
    }
  }
  const names = modn?.data ?? new Uint8Array();
  const doodads: WmoDoodad[] = [];
  if (modd) {
    const reader = new Reader(modd.data);
    for (let offset = 0; offset + 40 <= modd.data.length; offset += 40) {
      const packed = reader.u32(offset);
      const nameOffset = packed & 0x00ffffff;
      doodads.push({
        path: readName(names, nameOffset),
        position: [reader.f32(offset + 4), reader.f32(offset + 8), reader.f32(offset + 12)],
        quaternion: [
          reader.f32(offset + 16),
          reader.f32(offset + 20),
          reader.f32(offset + 24),
          reader.f32(offset + 28),
        ],
        scale: reader.f32(offset + 32),
      });
    }
  }
  return {
    groupCount,
    materials,
    doodadSets,
    doodads,
    boundingBox: {
      min: [header.f32(0x24), header.f32(0x28), header.f32(0x2c)],
      max: [header.f32(0x30), header.f32(0x34), header.f32(0x38)],
    },
  };
};

const F_RENDER = 0x20;
const F_DETAIL = 0x04;
const F_COLLISION = 0x08;

export const triangleCollides = (flags: number): boolean => {
  if ((flags & F_COLLISION) !== 0) {
    return true;
  }
  if ((flags & F_RENDER) !== 0 && (flags & F_DETAIL) === 0) {
    return true;
  }
  return false;
};

export const parseWmoGroup = (data: Uint8Array): WmoGroup => {
  const top = readChunks(data);
  const mogp = chunkByMagic(top, 'MOGP');
  const nested = mogp ? readChunks(mogp.data.subarray(Math.min(68, mogp.data.length))) : top;
  const source = nested.length > 0 ? nested : top;
  const flags = mogp && mogp.data.length >= 12 ? new Reader(mogp.data).u32(8) : 0;
  const movt = chunkByMagic(source, 'MOVT') ?? chunkByMagic(top, 'MOVT');
  const monr = chunkByMagic(source, 'MONR') ?? chunkByMagic(top, 'MONR');
  const motv = chunkByMagic(source, 'MOTV') ?? chunkByMagic(top, 'MOTV');
  const movi = chunkByMagic(source, 'MOVI') ?? chunkByMagic(top, 'MOVI');
  const mopy = chunkByMagic(source, 'MOPY') ?? chunkByMagic(top, 'MOPY');
  const moba = chunkByMagic(source, 'MOBA') ?? chunkByMagic(top, 'MOBA');
  const mocv = chunkByMagic(source, 'MOCV') ?? chunkByMagic(top, 'MOCV');
  if (!movt || !movi) {
    throw new Error('WMO group is missing vertices or indices');
  }
  const vertexCount = Math.floor(movt.data.length / 12);
  const vertices = new Float32Array(vertexCount * 3);
  const vertReader = new Reader(movt.data);
  for (let i = 0; i < vertexCount * 3; i += 1) {
    vertices[i] = vertReader.f32(i * 4);
  }
  const normals = new Float32Array(vertexCount * 3);
  if (monr) {
    const normalReader = new Reader(monr.data);
    const count = Math.min(vertexCount * 3, Math.floor(monr.data.length / 4));
    for (let i = 0; i < count; i += 1) {
      normals[i] = normalReader.f32(i * 4);
    }
  }
  const readUvs = (chunk: { data: Uint8Array } | null): Float32Array | null => {
    if (!chunk) {
      return null;
    }
    const uvReader = new Reader(chunk.data);
    const values = new Float32Array(vertexCount * 2);
    const count = Math.min(vertexCount * 2, Math.floor(chunk.data.length / 4));
    for (let i = 0; i < count; i += 1) {
      values[i] = uvReader.f32(i * 4);
    }
    return values;
  };
  const motvs = source.filter((chunk) => chunk.magic === 'MOTV');
  const uvs = readUvs(motvs[0] ?? motv) ?? new Float32Array(vertexCount * 2);
  const uvs2 = motvs.length > 1 ? readUvs(motvs[1] ?? null) : null;
  const indexCount = Math.floor(movi.data.length / 2);
  const indices = new Uint16Array(indexCount);
  const indexReader = new Reader(movi.data);
  for (let i = 0; i < indexCount; i += 1) {
    indices[i] = indexReader.u16(i * 2);
  }
  const triCount = mopy ? Math.floor(mopy.data.length / 2) : Math.floor(indexCount / 3);
  const triangleFlags = new Uint8Array(triCount);
  const triangleMaterials = new Uint8Array(triCount);
  if (mopy) {
    for (let i = 0; i < triCount; i += 1) {
      triangleFlags[i] = mopy.data[i * 2] ?? 0;
      triangleMaterials[i] = mopy.data[i * 2 + 1] ?? 0;
    }
  }
  const batches: WmoBatch[] = [];
  if (moba) {
    const reader = new Reader(moba.data);
    for (let offset = 0; offset + 24 <= moba.data.length; offset += 24) {
      batches.push({
        indexStart: reader.u32(offset + 0x0c),
        indexCount: reader.u16(offset + 0x10),
        materialId: reader.u8(offset + 0x17),
      });
    }
  }
  const mocvs = source.filter((chunk) => chunk.magic === 'MOCV');
  const readColors = (chunk: { data: Uint8Array } | undefined): Uint8Array | null => {
    if (!chunk || chunk.data.length < vertexCount * 4) {
      return null;
    }
    const converted = new Uint8Array(vertexCount * 4);
    for (let i = 0; i < vertexCount; i += 1) {
      const b = chunk.data[i * 4] ?? 255;
      const g = chunk.data[i * 4 + 1] ?? 255;
      const r = chunk.data[i * 4 + 2] ?? 255;
      const a = chunk.data[i * 4 + 3] ?? 255;
      converted[i * 4] = r;
      converted[i * 4 + 1] = g;
      converted[i * 4 + 2] = b;
      converted[i * 4 + 3] = a;
    }
    return converted;
  };
  const hasVertexColors = (flags & 0x4) !== 0;
  const hasBlendColors = (flags & 0x1000000) !== 0;
  let colors: Uint8Array | null = null;
  let blendSource: { data: Uint8Array } | undefined;
  if (hasVertexColors || !hasBlendColors) {
    colors = readColors(mocvs[0] ?? mocv ?? undefined);
  }
  if (hasBlendColors) {
    blendSource = hasVertexColors ? mocvs[1] : mocvs[0] ?? mocv ?? undefined;
  }
  let blendWeights: Uint8Array | null = null;
  if (blendSource && blendSource.data.length >= vertexCount * 4) {
    blendWeights = new Uint8Array(vertexCount);
    for (let i = 0; i < vertexCount; i += 1) {
      blendWeights[i] = blendSource.data[i * 4 + 3] ?? 0;
    }
  }
  return {
    flags,
    vertices,
    normals,
    uvs,
    uvs2,
    colors,
    blendWeights,
    indices,
    triangleFlags,
    triangleMaterials,
    batches,
  };
};

export const wmoGroupPath = (rootPath: string, index: number): string => {
  const slash = Math.max(rootPath.lastIndexOf('\\'), rootPath.lastIndexOf('/'));
  const dot = rootPath.lastIndexOf('.');
  const base = dot > slash ? rootPath.slice(0, dot) : rootPath;
  return `${base}_${index.toString().padStart(3, '0')}.wmo`;
};

export const doodadsForSet = (root: WmoRoot, doodadSet: number): WmoDoodad[] => {
  const chosen: WmoDoodad[] = [];
  const ranges: WmoDoodadSet[] = [];
  const globalSet = root.doodadSets[0];
  if (globalSet) {
    ranges.push(globalSet);
  }
  if (doodadSet > 0) {
    const extra = root.doodadSets[doodadSet];
    if (extra) {
      ranges.push(extra);
    }
  }
  const seen = new Set<number>();
  for (const range of ranges) {
    for (let i = 0; i < range.count; i += 1) {
      const index = range.startIndex + i;
      if (seen.has(index)) {
        continue;
      }
      seen.add(index);
      const doodad = root.doodads[index];
      if (doodad) {
        chosen.push(doodad);
      }
    }
  }
  if (ranges.length === 0) {
    return root.doodads;
  }
  return chosen;
};

export const GROUP_ANTIPORTAL = 0x04000000;
export const GROUP_NO_DRAW = 0x08000000;

/** Two diffuse textures. Env shaders (3, 5) use the second slot as a reflection, not a blend. */
export const wmoBlendsSecondLayer = (shader: number, texture2: string | null): boolean => {
  if (!texture2) {
    return false;
  }
  return shader === 6 || shader === 8 || shader === 9 || shader === 13;
};
