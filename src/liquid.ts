import { Reader } from './binary';
import { chunkOrigin, UNIT_SIZE } from './coords';
import { createMutableMesh, finishMesh, pushVertex, type MeshData } from './meshFormat';

export type LiquidInstance = {
  liquidType: number;
  vertexFormat: number;
  minHeight: number;
  maxHeight: number;
  xOffset: number;
  yOffset: number;
  width: number;
  height: number;
  /** Absolute world Z per vertex, row-major, (height+1) by (width+1). Null when the file has no height map. */
  heights: Float32Array | null;
  /** Bit per cell, LSB first. Null means every cell exists. */
  exists: Uint8Array | null;
};

export type LiquidChunk = {
  indexX: number;
  indexY: number;
  instances: LiquidInstance[];
};

const INSTANCE_BYTES = 24;

const cellExists = (exists: Uint8Array | null, width: number, row: number, col: number): boolean => {
  if (!exists) {
    return true;
  }
  const bit = row * width + col;
  const byte = exists[bit >> 3] ?? 0;
  return (byte & (1 << (bit & 7))) !== 0;
};

/**
 * MH2O. Offsets are relative to the start of the chunk payload.
 * A missing vertex block is a flat surface at minHeight, except liquid type 2
 * (ocean), which the client draws at height 0.
 */
export const parseMh2o = (data: Uint8Array): LiquidChunk[] => {
  const reader = new Reader(data);
  const chunks: LiquidChunk[] = [];
  const headerCount = Math.min(256, Math.floor(data.length / 12));
  for (let index = 0; index < headerCount; index += 1) {
    const base = index * 12;
    const offsetInstances = reader.u32(base);
    const layerCount = reader.u32(base + 4);
    if (layerCount === 0 || offsetInstances === 0) {
      continue;
    }
    const instances: LiquidInstance[] = [];
    for (let layer = 0; layer < layerCount; layer += 1) {
      const offset = offsetInstances + layer * INSTANCE_BYTES;
      if (offset + INSTANCE_BYTES > data.length) {
        break;
      }
      const liquidType = reader.u16(offset);
      const vertexFormat = reader.u16(offset + 2);
      const minHeight = reader.f32(offset + 4);
      const maxHeight = reader.f32(offset + 8);
      const xOffset = reader.u8(offset + 12);
      const yOffset = reader.u8(offset + 13);
      const width = reader.u8(offset + 14);
      const height = reader.u8(offset + 15);
      const offsetExists = reader.u32(offset + 16);
      const offsetVertex = reader.u32(offset + 20);
      const usedWidth = width === 0 ? 8 : width;
      const usedHeight = height === 0 ? 8 : height;
      const vertexCount = (usedWidth + 1) * (usedHeight + 1);
      let heights: Float32Array | null = null;
      if (offsetVertex !== 0 && offsetVertex + vertexCount * 4 <= data.length) {
        heights = new Float32Array(vertexCount);
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
          heights[vertex] = reader.f32(offsetVertex + vertex * 4);
        }
      }
      let exists: Uint8Array | null = null;
      if (offsetExists !== 0) {
        const byteCount = Math.ceil((usedWidth * usedHeight) / 8);
        if (offsetExists + byteCount <= data.length) {
          exists = data.subarray(offsetExists, offsetExists + byteCount);
        }
      }
      instances.push({
        liquidType,
        vertexFormat,
        minHeight,
        maxHeight,
        xOffset,
        yOffset,
        width: usedWidth,
        height: usedHeight,
        heights,
        exists,
      });
    }
    if (instances.length === 0) {
      continue;
    }
    chunks.push({
      indexX: index % 16,
      indexY: Math.floor(index / 16),
      instances,
    });
  }
  return chunks;
};

export const liquidColor = (liquidType: number): [number, number, number] => {
  if (liquidType === 3) {
    return [0.72, 0.24, 0.08];
  }
  if (liquidType === 4) {
    return [0.22, 0.55, 0.16];
  }
  return [0.16, 0.38, 0.62];
};

const vertexHeight = (instance: LiquidInstance, index: number): number => {
  const stored = instance.heights?.[index];
  if (stored !== undefined) {
    return stored;
  }
  if (instance.liquidType === 2 && instance.vertexFormat === 2) {
    return 0;
  }
  return instance.minHeight;
};

export const meshFromLiquids = (tileX: number, tileY: number, chunks: LiquidChunk[]): MeshData => {
  const mesh = createMutableMesh();
  const bucket: number[] = [];
  for (const chunk of chunks) {
    const [originX, originY] = chunkOrigin(tileX, tileY, chunk.indexX, chunk.indexY);
    for (const instance of chunk.instances) {
      const columns = instance.width + 1;
      for (let row = 0; row < instance.height; row += 1) {
        for (let col = 0; col < instance.width; col += 1) {
          if (!cellExists(instance.exists, instance.width, row, col)) {
            continue;
          }
          const corners = [
            [col, row],
            [col + 1, row],
            [col + 1, row + 1],
            [col, row + 1],
          ];
          const ids: number[] = [];
          for (const corner of corners) {
            const cx = corner[0] ?? 0;
            const cy = corner[1] ?? 0;
            const x = originX - (instance.xOffset + cx) * UNIT_SIZE;
            const y = originY - (instance.yOffset + cy) * UNIT_SIZE;
            const z = vertexHeight(instance, cy * columns + cx);
            ids.push(pushVertex(mesh, x, y, z, 0, 0, 1, cx / instance.width, cy / instance.height));
          }
          bucket.push(ids[0] ?? 0, ids[1] ?? 0, ids[2] ?? 0, ids[0] ?? 0, ids[2] ?? 0, ids[3] ?? 0);
        }
      }
    }
  }
  if (bucket.length > 0) {
    const indexStart = mesh.indices.length;
    for (const index of bucket) {
      mesh.indices.push(index);
    }
    mesh.batches.push({ indexStart, indexCount: bucket.length, material: 0 });
  }
  return finishMesh(mesh);
};
