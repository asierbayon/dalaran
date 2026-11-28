import { Reader } from '../binary';
import type { BlendMode } from '../manifest';

/**
 * Wrath M2 (versions 260–271). Geometry for a static bind pose lives in the
 * MD20 vertex array plus the external `model00.skin` file.
 */

export type M2Batch = {
  indexStart: number;
  indexCount: number;
  texture: string | null;
  twoSided: boolean;
  blend: BlendMode;
  unlit: boolean;
};

export type M2Mesh = {
  name: string;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  /** Four weights then four bone indices per vertex, matching the M2 vertex. */
  boneWeights: Uint8Array;
  boneIndices: Uint8Array;
  indices: Uint32Array;
  batches: M2Batch[];
};

const VERTEX_SIZE = 48;

const blendFromMaterial = (mode: number): BlendMode => {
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

const readArray = (reader: Reader, offset: number): { count: number; offset: number } => {
  return { count: reader.u32(offset), offset: reader.u32(offset + 4) };
};

export const skinPathFor = (modelPath: string): string => {
  const slash = Math.max(modelPath.lastIndexOf('\\'), modelPath.lastIndexOf('/'));
  const dot = modelPath.lastIndexOf('.');
  const base = dot > slash ? modelPath.slice(0, dot) : modelPath;
  return `${base}00.skin`;
};

export const parseM2 = (modelBytes: Uint8Array, skinBytes: Uint8Array | null): M2Mesh => {
  const reader = new Reader(modelBytes);
  const magic = String.fromCharCode(modelBytes[0] ?? 0, modelBytes[1] ?? 0, modelBytes[2] ?? 0, modelBytes[3] ?? 0);
  if (magic !== 'MD20') {
    throw new Error(`Not an M2 file (magic ${magic})`);
  }
  const version = reader.u32(4);
  if (version < 260 || version >= 272) {
    throw new Error(`M2 version ${version} is outside the Wrath layout this parser supports`);
  }
  const nameArray = readArray(reader, 0x08);
  const name = reader.cString(nameArray.offset);
  const vertices = readArray(reader, 0x3c);
  const textures = readArray(reader, 0x50);
  const materials = readArray(reader, 0x70);
  const textureCombos = readArray(reader, 0x80);
  const positions = new Float32Array(vertices.count * 3);
  const normals = new Float32Array(vertices.count * 3);
  const uvs = new Float32Array(vertices.count * 2);
  const boneWeights = new Uint8Array(vertices.count * 4);
  const boneIndices = new Uint8Array(vertices.count * 4);
  for (let i = 0; i < vertices.count; i += 1) {
    const offset = vertices.offset + i * VERTEX_SIZE;
    positions[i * 3] = reader.f32(offset);
    positions[i * 3 + 1] = reader.f32(offset + 4);
    positions[i * 3 + 2] = reader.f32(offset + 8);
    boneWeights[i * 4] = reader.u8(offset + 12);
    boneWeights[i * 4 + 1] = reader.u8(offset + 13);
    boneWeights[i * 4 + 2] = reader.u8(offset + 14);
    boneWeights[i * 4 + 3] = reader.u8(offset + 15);
    boneIndices[i * 4] = reader.u8(offset + 16);
    boneIndices[i * 4 + 1] = reader.u8(offset + 17);
    boneIndices[i * 4 + 2] = reader.u8(offset + 18);
    boneIndices[i * 4 + 3] = reader.u8(offset + 19);
    normals[i * 3] = reader.f32(offset + 20);
    normals[i * 3 + 1] = reader.f32(offset + 24);
    normals[i * 3 + 2] = reader.f32(offset + 28);
    uvs[i * 2] = reader.f32(offset + 32);
    uvs[i * 2 + 1] = reader.f32(offset + 36);
  }
  const textureNames: Array<string | null> = [];
  for (let i = 0; i < textures.count; i += 1) {
    const offset = textures.offset + i * 16;
    const type = reader.u32(offset);
    const filename = readArray(reader, offset + 8);
    if (type === 0 && filename.count > 1) {
      textureNames.push(reader.cString(filename.offset));
    } else {
      textureNames.push(null);
    }
  }
  const materialFlags: number[] = [];
  const materialBlends: number[] = [];
  for (let i = 0; i < materials.count; i += 1) {
    const offset = materials.offset + i * 4;
    materialFlags.push(reader.u16(offset));
    materialBlends.push(reader.u16(offset + 2));
  }
  const comboOf = (index: number): number => {
    if (index < 0 || textureCombos.offset + index * 2 + 2 > modelBytes.length) {
      return 0;
    }
    return reader.u16(textureCombos.offset + index * 2);
  };
  if (!skinBytes) {
    return collisionMesh(reader, name, positions, normals, uvs);
  }
  const skin = parseSkin(skinBytes);
  const indices = new Uint32Array(skin.triangles.length);
  for (let i = 0; i < skin.triangles.length; i += 1) {
    const local = skin.triangles[i] ?? 0;
    indices[i] = skin.lookup[local] ?? local;
  }
  const batches: M2Batch[] = [];
  const seen = new Set<number>();
  for (const batch of skin.batches) {
    if (seen.has(batch.submesh)) {
      continue;
    }
    const submesh = skin.submeshes[batch.submesh];
    if (!submesh || submesh.indexCount === 0) {
      continue;
    }
    seen.add(batch.submesh);
    const textureIndex = comboOf(batch.textureComboIndex);
    const texture = textureNames[textureIndex] ?? null;
    const flags = materialFlags[batch.materialIndex] ?? 0;
    const blendMode = materialBlends[batch.materialIndex] ?? 0;
    batches.push({
      indexStart: submesh.indexStart,
      indexCount: submesh.indexCount,
      texture,
      twoSided: (flags & 0x04) !== 0,
      unlit: (flags & 0x01) !== 0,
      blend: blendFromMaterial(blendMode),
    });
  }
  if (batches.length === 0 && indices.length >= 3) {
    batches.push({
      indexStart: 0,
      indexCount: indices.length,
      texture: textureNames[0] ?? null,
      twoSided: false,
      unlit: false,
      blend: 'opaque',
    });
  }
  return { name, positions, normals, uvs, boneWeights, boneIndices, indices, batches };
};

const collisionMesh = (
  reader: Reader,
  name: string,
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array,
): M2Mesh => {
  const collisionIndices = readArray(reader, 0xd8);
  const collisionPositions = readArray(reader, 0xe0);
  const usedPositions = collisionPositions.count > 0 ? new Float32Array(collisionPositions.count * 3) : positions;
  const usedNormals = new Float32Array(usedPositions.length);
  const usedUvs = new Float32Array((usedPositions.length / 3) * 2);
  if (collisionPositions.count > 0) {
    for (let i = 0; i < collisionPositions.count; i += 1) {
      const offset = collisionPositions.offset + i * 12;
      usedPositions[i * 3] = reader.f32(offset);
      usedPositions[i * 3 + 1] = reader.f32(offset + 4);
      usedPositions[i * 3 + 2] = reader.f32(offset + 8);
      usedNormals[i * 3 + 2] = 1;
    }
  } else {
    usedNormals.set(normals);
    usedUvs.set(uvs);
  }
  const indices = new Uint32Array(collisionIndices.count);
  for (let i = 0; i < collisionIndices.count; i += 1) {
    indices[i] = reader.u16(collisionIndices.offset + i * 2);
  }
  const batches: M2Batch[] = [];
  if (indices.length >= 3) {
    batches.push({
      indexStart: 0,
      indexCount: indices.length,
      texture: null,
      twoSided: false,
      unlit: true,
      blend: 'opaque',
    });
  }
  return {
    name,
    positions: usedPositions,
    normals: usedNormals,
    uvs: usedUvs,
    boneWeights: new Uint8Array(usedPositions.length / 3 * 4),
    boneIndices: new Uint8Array(usedPositions.length / 3 * 4),
    indices,
    batches,
  };
};

type SkinSubmesh = { indexStart: number; indexCount: number };
type SkinBatch = { submesh: number; materialIndex: number; textureComboIndex: number };

const parseSkin = (
  data: Uint8Array,
): { lookup: Uint16Array; triangles: Uint16Array; submeshes: SkinSubmesh[]; batches: SkinBatch[] } => {
  const reader = new Reader(data);
  const magic = String.fromCharCode(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0);
  if (magic !== 'SKIN') {
    throw new Error(`Not a skin file (magic ${magic})`);
  }
  const lookupCount = reader.u32(4);
  const lookupOffset = reader.u32(8);
  const triangleCount = reader.u32(12);
  const triangleOffset = reader.u32(16);
  const submeshCount = reader.u32(28);
  const submeshOffset = reader.u32(32);
  const batchCount = reader.u32(36);
  const batchOffset = reader.u32(40);
  const lookup = new Uint16Array(lookupCount);
  for (let i = 0; i < lookupCount; i += 1) {
    lookup[i] = reader.u16(lookupOffset + i * 2);
  }
  const triangles = new Uint16Array(triangleCount);
  for (let i = 0; i < triangleCount; i += 1) {
    triangles[i] = reader.u16(triangleOffset + i * 2);
  }
  const submeshes: SkinSubmesh[] = [];
  for (let i = 0; i < submeshCount; i += 1) {
    const offset = submeshOffset + i * 48;
    submeshes.push({
      indexStart: reader.u16(offset + 8),
      indexCount: reader.u16(offset + 10),
    });
  }
  const batches: SkinBatch[] = [];
  for (let i = 0; i < batchCount; i += 1) {
    const offset = batchOffset + i * 24;
    batches.push({
      submesh: reader.u16(offset + 4),
      materialIndex: reader.u16(offset + 10),
      textureComboIndex: reader.u16(offset + 16),
    });
  }
  return { lookup, triangles, submeshes, batches };
};
