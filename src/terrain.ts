import { CHUNK_SIZE, UNIT_SIZE, innerIndex, outerIndex, vertexWorld } from './coords';
import { createMutableMesh, finishMesh, pushVertex, type MeshData } from './meshFormat';

export type HeightChunk = {
  baseX: number;
  baseY: number;
  baseZ: number;
  holes: number;
  heights: Float32Array;
  texture: string | null;
  indexX?: number;
  indexY?: number;
};

export const holeAt = (holes: number, cellRow: number, cellCol: number): boolean => {
  const quadRow = cellRow >> 1;
  const quadCol = cellCol >> 1;
  const bit = 1 << (quadRow * 4 + quadCol);
  return (holes & bit) !== 0;
};

const barycentric = (
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): [number, number, number] | null => {
  const v0x = bx - ax;
  const v0y = by - ay;
  const v1x = cx - ax;
  const v1y = cy - ay;
  const v2x = px - ax;
  const v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-8) {
    return null;
  }
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  if (u < -1e-4 || v < -1e-4 || u + v > 1 + 1e-4) {
    return null;
  }
  return [1 - u - v, u, v];
};

/** Height above the chunk base at a point inside the chunk, or null on a hole / miss. */
export const sampleChunkHeight = (chunk: HeightChunk, x: number, y: number): number | null => {
  const colF = (chunk.baseX - x) / UNIT_SIZE;
  const rowF = (chunk.baseY - y) / UNIT_SIZE;
  if (colF < -1e-4 || rowF < -1e-4 || colF > 8 + 1e-4 || rowF > 8 + 1e-4) {
    return null;
  }
  const cellCol = Math.min(7, Math.floor(Math.max(0, colF)));
  const cellRow = Math.min(7, Math.floor(Math.max(0, rowF)));
  if (holeAt(chunk.holes, cellRow, cellCol)) {
    return null;
  }
  const fc = colF - cellCol;
  const fr = rowF - cellRow;
  const h00 = chunk.heights[outerIndex(cellRow, cellCol)] ?? 0;
  const h10 = chunk.heights[outerIndex(cellRow, cellCol + 1)] ?? 0;
  const h01 = chunk.heights[outerIndex(cellRow + 1, cellCol)] ?? 0;
  const h11 = chunk.heights[outerIndex(cellRow + 1, cellCol + 1)] ?? 0;
  const hc = chunk.heights[innerIndex(cellRow, cellCol)] ?? 0;
  const tris: Array<[[number, number, number], [number, number, number], [number, number, number]]> = [
    [[0, 0, h00], [1, 0, h10], [0.5, 0.5, hc]],
    [[1, 0, h10], [1, 1, h11], [0.5, 0.5, hc]],
    [[1, 1, h11], [0, 1, h01], [0.5, 0.5, hc]],
    [[0, 1, h01], [0, 0, h00], [0.5, 0.5, hc]],
  ];
  for (const tri of tris) {
    const weights = barycentric(fc, fr, tri[0][0], tri[0][1], tri[1][0], tri[1][1], tri[2][0], tri[2][1]);
    if (!weights) {
      continue;
    }
    const height = weights[0] * tri[0][2] + weights[1] * tri[1][2] + weights[2] * tri[2][2];
    return chunk.baseZ + height;
  }
  return null;
};

export const chunkKey = (baseX: number, baseY: number): string => {
  return `${Math.round(baseX * 100)}_${Math.round(baseY * 100)}`;
};

export const chunkKeyForPoint = (x: number, y: number): string => {
  const baseX = Math.ceil((x - 1e-3) / CHUNK_SIZE) * CHUNK_SIZE;
  const baseY = Math.ceil((y - 1e-3) / CHUNK_SIZE) * CHUNK_SIZE;
  return chunkKey(baseX, baseY);
};

const faceNormal = (
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): [number, number, number] => {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
};

const chunkUv = (chunk: HeightChunk, u: number, v: number, atlas: boolean): [number, number] => {
  if (!atlas) {
    return [u, v];
  }
  const cellX = Math.min(15, Math.max(0, chunk.indexX ?? 0));
  const cellY = Math.min(15, Math.max(0, chunk.indexY ?? 0));
  return [(cellX + u) / 16, (cellY + v) / 16];
};

export const meshFromChunks = (
  chunks: HeightChunk[],
  options?: { atlas?: boolean },
): { mesh: MeshData; textures: string[] } => {
  const atlas = options?.atlas === true;
  const mesh = createMutableMesh();
  const buckets = new Map<string, number[]>();
  for (const chunk of chunks) {
    const texture = atlas ? '' : chunk.texture ?? '';
    let bucket = buckets.get(texture);
    if (!bucket) {
      bucket = [];
      buckets.set(texture, bucket);
    }
    const outer: number[][] = [];
    for (let row = 0; row < 9; row += 1) {
      const line: number[] = [];
      for (let col = 0; col < 9; col += 1) {
        const height = chunk.heights[outerIndex(row, col)] ?? 0;
        const [x, y, z] = vertexWorld(chunk.baseX, chunk.baseY, chunk.baseZ, row, col, height);
        const [u, v] = chunkUv(chunk, col / 8, row / 8, atlas);
        line.push(pushVertex(mesh, x, y, z, 0, 0, 1, u, v));
      }
      outer.push(line);
    }
    const inner: number[][] = [];
    for (let row = 0; row < 8; row += 1) {
      const line: number[] = [];
      for (let col = 0; col < 8; col += 1) {
        const height = chunk.heights[innerIndex(row, col)] ?? 0;
        const [x, y, z] = vertexWorld(chunk.baseX, chunk.baseY, chunk.baseZ, row + 0.5, col + 0.5, height);
        const [u, v] = chunkUv(chunk, (col + 0.5) / 8, (row + 0.5) / 8, atlas);
        line.push(pushVertex(mesh, x, y, z, 0, 0, 1, u, v));
      }
      inner.push(line);
    }
    for (let row = 0; row < 8; row += 1) {
      for (let col = 0; col < 8; col += 1) {
        if (holeAt(chunk.holes, row, col)) {
          continue;
        }
        const o00 = outer[row]?.[col] ?? 0;
        const o10 = outer[row]?.[col + 1] ?? 0;
        const o01 = outer[row + 1]?.[col] ?? 0;
        const o11 = outer[row + 1]?.[col + 1] ?? 0;
        const mid = inner[row]?.[col] ?? 0;
        const tris = [
          [o00, o10, mid],
          [o10, o11, mid],
          [o11, o01, mid],
          [o01, o00, mid],
        ];
        for (const tri of tris) {
          bucket.push(tri[0] ?? 0, tri[1] ?? 0, tri[2] ?? 0);
        }
      }
    }
  }
  const textures: string[] = [];
  let material = 0;
  for (const [texture, bucket] of buckets) {
    const indexStart = mesh.indices.length;
    for (const index of bucket) {
      mesh.indices.push(index);
    }
    mesh.batches.push({ indexStart, indexCount: bucket.length, material });
    textures.push(texture);
    material += 1;
  }
  const finished = finishMesh(mesh);
  const accum = new Float32Array(finished.positions.length);
  const counts = new Uint16Array(finished.positions.length / 3);
  for (let i = 0; i < finished.indices.length; i += 3) {
    const ia = finished.indices[i] ?? 0;
    const ib = finished.indices[i + 1] ?? 0;
    const ic = finished.indices[i + 2] ?? 0;
    const [nx, ny, nz] = faceNormal(
      finished.positions[ia * 3] ?? 0,
      finished.positions[ia * 3 + 1] ?? 0,
      finished.positions[ia * 3 + 2] ?? 0,
      finished.positions[ib * 3] ?? 0,
      finished.positions[ib * 3 + 1] ?? 0,
      finished.positions[ib * 3 + 2] ?? 0,
      finished.positions[ic * 3] ?? 0,
      finished.positions[ic * 3 + 1] ?? 0,
      finished.positions[ic * 3 + 2] ?? 0,
    );
    for (const index of [ia, ib, ic]) {
      accum[index * 3] = (accum[index * 3] ?? 0) + nx;
      accum[index * 3 + 1] = (accum[index * 3 + 1] ?? 0) + ny;
      accum[index * 3 + 2] = (accum[index * 3 + 2] ?? 0) + nz;
      counts[index] = (counts[index] ?? 0) + 1;
    }
  }
  for (let i = 0; i < counts.length; i += 1) {
    const count = counts[i] || 1;
    const nx = (accum[i * 3] ?? 0) / count;
    const ny = (accum[i * 3 + 1] ?? 0) / count;
    const nz = (accum[i * 3 + 2] ?? 1) / count;
    const len = Math.hypot(nx, ny, nz) || 1;
    finished.normals[i * 3] = nx / len;
    finished.normals[i * 3 + 1] = ny / len;
    finished.normals[i * 3 + 2] = nz / len;
  }
  return { mesh: finished, textures };
};

export const encodeHeightfield = (chunks: HeightChunk[]): Uint8Array => {
  const out = new Uint8Array(12 + chunks.length * (20 + 145 * 4));
  out.set(new TextEncoder().encode('DHGT'), 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, 1, true);
  view.setUint32(8, chunks.length, true);
  let offset = 12;
  for (const chunk of chunks) {
    view.setFloat32(offset, chunk.baseX, true);
    view.setFloat32(offset + 4, chunk.baseY, true);
    view.setFloat32(offset + 8, chunk.baseZ, true);
    view.setUint32(offset + 12, chunk.holes, true);
    view.setUint32(offset + 16, 0, true);
    offset += 20;
    for (let i = 0; i < 145; i += 1) {
      view.setFloat32(offset, chunk.heights[i] ?? 0, true);
      offset += 4;
    }
  }
  return out;
};

export const decodeHeightfield = (data: Uint8Array): HeightChunk[] => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const magic = String.fromCharCode(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0);
  if (magic !== 'DHGT') {
    throw new Error(`Not a heightfield (magic ${magic})`);
  }
  const count = view.getUint32(8, true);
  const chunks: HeightChunk[] = [];
  let offset = 12;
  for (let i = 0; i < count; i += 1) {
    const baseX = view.getFloat32(offset, true);
    const baseY = view.getFloat32(offset + 4, true);
    const baseZ = view.getFloat32(offset + 8, true);
    const holes = view.getUint32(offset + 12, true);
    offset += 20;
    const heights = new Float32Array(145);
    for (let h = 0; h < 145; h += 1) {
      heights[h] = view.getFloat32(offset, true);
      offset += 4;
    }
    chunks.push({ baseX, baseY, baseZ, holes, heights, texture: null });
  }
  return chunks;
};
