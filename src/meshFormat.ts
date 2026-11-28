import type { Bounds } from './manifest';
import { emptyBounds, includePoint } from './manifest';

export type MeshBatch = {
  indexStart: number;
  indexCount: number;
  material: number;
};

export type MeshData = {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Uint8Array;
  indices: Uint32Array;
  batches: MeshBatch[];
  bounds: Bounds;
};

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

export const encodeMesh = (mesh: MeshData): Uint8Array => {
  const header = 44;
  const vertexBytes = mesh.positions.length / 3 * 36;
  const indexBytes = mesh.indices.length * 4;
  const batchBytes = mesh.batches.length * 12;
  const out = new Uint8Array(header + vertexBytes + indexBytes + batchBytes);
  out.set(text('DMSH'), 0);
  const view = new DataView(out.buffer);
  const vertexCount = mesh.positions.length / 3;
  view.setUint32(4, 1, true);
  view.setUint32(8, vertexCount, true);
  view.setUint32(12, mesh.indices.length, true);
  view.setUint32(16, mesh.batches.length, true);
  view.setFloat32(20, mesh.bounds.min[0], true);
  view.setFloat32(24, mesh.bounds.min[1], true);
  view.setFloat32(28, mesh.bounds.min[2], true);
  view.setFloat32(32, mesh.bounds.max[0], true);
  view.setFloat32(36, mesh.bounds.max[1], true);
  view.setFloat32(40, mesh.bounds.max[2], true);
  let offset = header;
  for (let i = 0; i < vertexCount; i += 1) {
    view.setFloat32(offset, mesh.positions[i * 3] ?? 0, true);
    view.setFloat32(offset + 4, mesh.positions[i * 3 + 1] ?? 0, true);
    view.setFloat32(offset + 8, mesh.positions[i * 3 + 2] ?? 0, true);
    view.setFloat32(offset + 12, mesh.normals[i * 3] ?? 0, true);
    view.setFloat32(offset + 16, mesh.normals[i * 3 + 1] ?? 0, true);
    view.setFloat32(offset + 20, mesh.normals[i * 3 + 2] ?? 1, true);
    view.setFloat32(offset + 24, mesh.uvs[i * 2] ?? 0, true);
    view.setFloat32(offset + 28, mesh.uvs[i * 2 + 1] ?? 0, true);
    out[offset + 32] = mesh.colors[i * 4] ?? 255;
    out[offset + 33] = mesh.colors[i * 4 + 1] ?? 255;
    out[offset + 34] = mesh.colors[i * 4 + 2] ?? 255;
    out[offset + 35] = mesh.colors[i * 4 + 3] ?? 255;
    offset += 36;
  }
  for (let i = 0; i < mesh.indices.length; i += 1) {
    view.setUint32(offset, mesh.indices[i] ?? 0, true);
    offset += 4;
  }
  for (const batch of mesh.batches) {
    view.setUint32(offset, batch.indexStart, true);
    view.setUint32(offset + 4, batch.indexCount, true);
    view.setUint32(offset + 8, batch.material, true);
    offset += 12;
  }
  return out;
};

export const decodeMesh = (data: Uint8Array): MeshData => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const magic = String.fromCharCode(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0);
  if (magic !== 'DMSH') {
    throw new Error(`Not a mesh file (magic ${magic})`);
  }
  const version = view.getUint32(4, true);
  if (version !== 1) {
    throw new Error(`Unsupported mesh version ${version}`);
  }
  const vertexCount = view.getUint32(8, true);
  const indexCount = view.getUint32(12, true);
  const batchCount = view.getUint32(16, true);
  const bounds: Bounds = {
    min: [view.getFloat32(20, true), view.getFloat32(24, true), view.getFloat32(28, true)],
    max: [view.getFloat32(32, true), view.getFloat32(36, true), view.getFloat32(40, true)],
  };
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const colors = new Uint8Array(vertexCount * 4);
  let offset = 44;
  for (let i = 0; i < vertexCount; i += 1) {
    positions[i * 3] = view.getFloat32(offset, true);
    positions[i * 3 + 1] = view.getFloat32(offset + 4, true);
    positions[i * 3 + 2] = view.getFloat32(offset + 8, true);
    normals[i * 3] = view.getFloat32(offset + 12, true);
    normals[i * 3 + 1] = view.getFloat32(offset + 16, true);
    normals[i * 3 + 2] = view.getFloat32(offset + 20, true);
    uvs[i * 2] = view.getFloat32(offset + 24, true);
    uvs[i * 2 + 1] = view.getFloat32(offset + 28, true);
    colors[i * 4] = data[offset + 32] ?? 255;
    colors[i * 4 + 1] = data[offset + 33] ?? 255;
    colors[i * 4 + 2] = data[offset + 34] ?? 255;
    colors[i * 4 + 3] = data[offset + 35] ?? 255;
    offset += 36;
  }
  const indices = new Uint32Array(indexCount);
  for (let i = 0; i < indexCount; i += 1) {
    indices[i] = view.getUint32(offset, true);
    offset += 4;
  }
  const batches: MeshBatch[] = [];
  for (let i = 0; i < batchCount; i += 1) {
    batches.push({
      indexStart: view.getUint32(offset, true),
      indexCount: view.getUint32(offset + 4, true),
      material: view.getUint32(offset + 8, true),
    });
    offset += 12;
  }
  return { positions, normals, uvs, colors, indices, batches, bounds };
};

export type MutableMesh = {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  indices: number[];
  batches: MeshBatch[];
  bounds: Bounds;
};

export const createMutableMesh = (): MutableMesh => {
  return {
    positions: [],
    normals: [],
    uvs: [],
    colors: [],
    indices: [],
    batches: [],
    bounds: emptyBounds(),
  };
};

export const pushVertex = (
  mesh: MutableMesh,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  u: number,
  v: number,
  r = 255,
  g = 255,
  b = 255,
  a = 255,
): number => {
  const index = mesh.positions.length / 3;
  mesh.positions.push(x, y, z);
  mesh.normals.push(nx, ny, nz);
  mesh.uvs.push(u, v);
  mesh.colors.push(r, g, b, a);
  includePoint(mesh.bounds, x, y, z);
  return index;
};

export const finishMesh = (mesh: MutableMesh): MeshData => {
  return {
    positions: Float32Array.from(mesh.positions),
    normals: Float32Array.from(mesh.normals),
    uvs: Float32Array.from(mesh.uvs),
    colors: Uint8Array.from(mesh.colors),
    indices: Uint32Array.from(mesh.indices),
    batches: mesh.batches,
    bounds: mesh.bounds,
  };
};
