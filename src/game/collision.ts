import { decodeHeightfield, sampleChunkHeight, type HeightChunk } from '../terrain';

export type Body = {
  radius: number;
  height: number;
  stepHeight: number;
  gravity: number;
};

export const PLAYER_BODY: Body = {
  radius: 0.45,
  height: 1.8,
  stepHeight: 0.6,
  gravity: 28,
};

export type BodyState = {
  x: number;
  y: number;
  z: number;
  vz: number;
};

const CELL = 8;

const cellKey = (ix: number, iy: number): number => {
  return (((ix + 4096) & 0xffff) << 16) | ((iy + 4096) & 0xffff);
};

const cellOf = (value: number): number => Math.floor(value / CELL);

export class CollisionWorld {
  private verts = new Float32Array(9 * 256);
  private flags = new Uint8Array(256);
  private count = 0;
  private readonly cells = new Map<number, number[]>();
  private readonly heightChunks = new Map<string, HeightChunk>();

  addTriangle(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    walkable: boolean,
  ): void {
    if (this.count === this.flags.length) {
      const nextVerts = new Float32Array(this.verts.length * 2);
      nextVerts.set(this.verts);
      this.verts = nextVerts;
      const nextFlags = new Uint8Array(this.flags.length * 2);
      nextFlags.set(this.flags);
      this.flags = nextFlags;
    }
    const index = this.count;
    const base = index * 9;
    this.verts[base] = ax;
    this.verts[base + 1] = ay;
    this.verts[base + 2] = az;
    this.verts[base + 3] = bx;
    this.verts[base + 4] = by;
    this.verts[base + 5] = bz;
    this.verts[base + 6] = cx;
    this.verts[base + 7] = cy;
    this.verts[base + 8] = cz;
    this.flags[index] = walkable ? 1 : 0;
    this.count += 1;
    const minX = Math.min(ax, bx, cx);
    const maxX = Math.max(ax, bx, cx);
    const minY = Math.min(ay, by, cy);
    const maxY = Math.max(ay, by, cy);
    const x0 = cellOf(minX);
    const x1 = cellOf(maxX);
    const y0 = cellOf(minY);
    const y1 = cellOf(maxY);
    for (let ix = x0; ix <= x1; ix += 1) {
      for (let iy = y0; iy <= y1; iy += 1) {
        const key = cellKey(ix, iy);
        const list = this.cells.get(key);
        if (list) {
          list.push(index);
        } else {
          this.cells.set(key, [index]);
        }
      }
    }
  }

  addHeightChunk(chunk: HeightChunk): void {
    const key = `${Math.round(chunk.baseX * 100)}_${Math.round(chunk.baseY * 100)}`;
    this.heightChunks.set(key, chunk);
  }

  addHeightfieldFile(data: Uint8Array): void {
    for (const chunk of decodeHeightfield(data)) {
      this.addHeightChunk(chunk);
    }
  }

  groundBelow(x: number, y: number, zTop: number, zBottom: number): number | null {
    let best: number | null = null;
    const consider = (z: number | null): void => {
      if (z === null) {
        return;
      }
      if (z > zTop + 1e-3 || z < zBottom) {
        return;
      }
      if (best === null || z > best) {
        best = z;
      }
    };
    consider(this.sampleTerrain(x, y));
    const indices = this.indicesNear(x, y, 0.25);
    for (const index of indices) {
      if (this.flags[index] !== 1) {
        continue;
      }
      consider(this.rayDown(index, x, y, zTop, zBottom));
    }
    return best;
  }

  private sampleTerrain(x: number, y: number): number | null {
    const { CHUNK_SIZE } = terrainConstants();
    const baseX = Math.ceil((x - 1e-3) / CHUNK_SIZE) * CHUNK_SIZE;
    const baseY = Math.ceil((y - 1e-3) / CHUNK_SIZE) * CHUNK_SIZE;
    const chunk = this.heightChunks.get(`${Math.round(baseX * 100)}_${Math.round(baseY * 100)}`);
    if (!chunk) {
      return null;
    }
    return sampleChunkHeight(chunk, x, y);
  }

  private indicesNear(x: number, y: number, radius: number): number[] {
    const found: number[] = [];
    const seen = new Set<number>();
    const x0 = cellOf(x - radius);
    const x1 = cellOf(x + radius);
    const y0 = cellOf(y - radius);
    const y1 = cellOf(y + radius);
    for (let ix = x0; ix <= x1; ix += 1) {
      for (let iy = y0; iy <= y1; iy += 1) {
        const list = this.cells.get(cellKey(ix, iy));
        if (!list) {
          continue;
        }
        for (const index of list) {
          if (seen.has(index)) {
            continue;
          }
          seen.add(index);
          found.push(index);
        }
      }
    }
    return found;
  }

  private tri(index: number): number[] {
    const base = index * 9;
    return [
      this.verts[base] ?? 0,
      this.verts[base + 1] ?? 0,
      this.verts[base + 2] ?? 0,
      this.verts[base + 3] ?? 0,
      this.verts[base + 4] ?? 0,
      this.verts[base + 5] ?? 0,
      this.verts[base + 6] ?? 0,
      this.verts[base + 7] ?? 0,
      this.verts[base + 8] ?? 0,
    ];
  }

  private rayDown(index: number, x: number, y: number, zTop: number, zBottom: number): number | null {
    const t = this.tri(index);
    const ax = t[0] ?? 0;
    const ay = t[1] ?? 0;
    const az = t[2] ?? 0;
    const bx = t[3] ?? 0;
    const by = t[4] ?? 0;
    const bz = t[5] ?? 0;
    const cx = t[6] ?? 0;
    const cy = t[7] ?? 0;
    const cz = t[8] ?? 0;
    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    const px = e2y;
    const py = -e2x;
    const det = e1x * px + e1y * py;
    if (Math.abs(det) < 1e-8) {
      return null;
    }
    const inv = 1 / det;
    const tx = x - ax;
    const ty = y - ay;
    const tz = zTop - az;
    const u = (tx * px + ty * py) * inv;
    if (u < -1e-4 || u > 1 + 1e-4) {
      return null;
    }
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = -qz * inv;
    if (v < -1e-4 || u + v > 1 + 1e-4) {
      return null;
    }
    const hitT = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (hitT < -1e-4) {
      return null;
    }
    const hitZ = zTop - hitT;
    if (hitZ < zBottom - 1e-3) {
      return null;
    }
    return hitZ;
  }

  resolveWalls(x: number, y: number, z: number, body: Body): { x: number; y: number } {
    let px = x;
    let py = y;
    for (let iter = 0; iter < 4; iter += 1) {
      const indices = this.indicesNear(px, py, body.radius);
      let pushed = false;
      for (const index of indices) {
        if (this.flags[index] === 1) {
          continue;
        }
        const t = this.tri(index);
        const maxZ = Math.max(t[2] ?? 0, t[5] ?? 0, t[8] ?? 0);
        const minZ = Math.min(t[2] ?? 0, t[5] ?? 0, t[8] ?? 0);
        if (maxZ <= z + body.stepHeight + 0.02) {
          continue;
        }
        if (minZ > z + body.height) {
          continue;
        }
        const cz = Math.min(z + body.height * 0.5, maxZ);
        const closest = closestPointOnTriangle(
          px,
          py,
          cz,
          t[0] ?? 0,
          t[1] ?? 0,
          t[2] ?? 0,
          t[3] ?? 0,
          t[4] ?? 0,
          t[5] ?? 0,
          t[6] ?? 0,
          t[7] ?? 0,
          t[8] ?? 0,
        );
        if (closest[2] < z - 0.05 || closest[2] > z + body.height + 0.05) {
          continue;
        }
        let dx = px - closest[0];
        let dy = py - closest[1];
        let horiz = Math.hypot(dx, dy);
        if (horiz < 1e-5) {
          const normal = horizontalNormal(t);
          dx = normal[0];
          dy = normal[1];
          horiz = 1;
        }
        if (horiz >= body.radius) {
          continue;
        }
        const scale = (body.radius - horiz) / horiz;
        px += dx * scale;
        py += dy * scale;
        pushed = true;
      }
      if (!pushed) {
        break;
      }
    }
    return { x: px, y: py };
  }
}

const terrainConstants = (): { CHUNK_SIZE: number } => {
  return { CHUNK_SIZE: 1600 / 3 / 16 };
};

const horizontalNormal = (t: number[]): [number, number] => {
  const ax = t[0] ?? 0;
  const ay = t[1] ?? 0;
  const az = t[2] ?? 0;
  const bx = t[3] ?? 0;
  const by = t[4] ?? 0;
  const bz = t[5] ?? 0;
  const cx = t[6] ?? 0;
  const cy = t[7] ?? 0;
  const cz = t[8] ?? 0;
  const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
  const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  const len = Math.hypot(nx, ny) || 1;
  return [nx / len, ny / len];
};

export const closestPointOnTriangle = (
  px: number,
  py: number,
  pz: number,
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
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    return [ax, ay, az];
  }
  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    return [bx, by, bz];
  }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [ax + abx * v, ay + aby * v, az + abz * v];
  }
  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    return [cx, cy, cz];
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [ax + acx * w, ay + acy * w, az + acz * w];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [bx + (cx - bx) * w, by + (cy - by) * w, bz + (cz - bz) * w];
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return [ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w];
};

export const stepBody = (
  world: CollisionWorld,
  state: BodyState,
  wishX: number,
  wishY: number,
  dt: number,
  body: Body,
): void => {
  const resolved = world.resolveWalls(state.x + wishX * dt, state.y + wishY * dt, state.z, body);
  const ground = world.groundBelow(resolved.x, resolved.y, state.z + body.stepHeight, state.z - 400);
  if (ground !== null && state.vz <= 0.01) {
    const drop = state.z - ground;
    if (drop <= 0.5 && drop >= -body.stepHeight) {
      state.x = resolved.x;
      state.y = resolved.y;
      state.z = ground;
      state.vz = 0;
      return;
    }
  }
  state.vz -= body.gravity * dt;
  if (state.vz < -50) {
    state.vz = -50;
  }
  let nextZ = state.z + state.vz * dt;
  if (ground !== null && state.vz <= 0 && nextZ <= ground) {
    nextZ = ground;
    state.vz = 0;
  }
  state.x = resolved.x;
  state.y = resolved.y;
  state.z = nextZ;
};

export const encodeCollision = (
  triangles: Array<{
    ax: number;
    ay: number;
    az: number;
    bx: number;
    by: number;
    bz: number;
    cx: number;
    cy: number;
    cz: number;
    walkable: boolean;
  }>,
): Uint8Array => {
  const out = new Uint8Array(12 + triangles.length * 40);
  out.set(new TextEncoder().encode('DCOL'), 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, 1, true);
  view.setUint32(8, triangles.length, true);
  let offset = 12;
  for (const tri of triangles) {
    const values = [tri.ax, tri.ay, tri.az, tri.bx, tri.by, tri.bz, tri.cx, tri.cy, tri.cz];
    for (const value of values) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
    view.setUint32(offset, tri.walkable ? 1 : 0, true);
    offset += 4;
  }
  return out;
};

export const loadCollisionFile = (world: CollisionWorld, data: Uint8Array): void => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const magic = String.fromCharCode(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0);
  if (magic !== 'DCOL') {
    throw new Error(`Not a collision file (magic ${magic})`);
  }
  const count = view.getUint32(8, true);
  let offset = 12;
  for (let i = 0; i < count; i += 1) {
    const values: number[] = [];
    for (let v = 0; v < 9; v += 1) {
      values.push(view.getFloat32(offset, true));
      offset += 4;
    }
    const walkable = view.getUint32(offset, true) === 1;
    offset += 4;
    world.addTriangle(
      values[0] ?? 0,
      values[1] ?? 0,
      values[2] ?? 0,
      values[3] ?? 0,
      values[4] ?? 0,
      values[5] ?? 0,
      values[6] ?? 0,
      values[7] ?? 0,
      values[8] ?? 0,
      walkable,
    );
  }
};
