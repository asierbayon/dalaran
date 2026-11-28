export type Bounds = {
  min: [number, number, number];
  max: [number, number, number];
};

export type BlendMode = 'opaque' | 'cutout' | 'blend' | 'add';

export type MaterialDef = {
  texture: string | null;
  twoSided: boolean;
  blend: BlendMode;
  unlit: boolean;
  color: [number, number, number];
  /** WoW addressing is repeat unless the material sets F_CLAMP_S / F_CLAMP_T. */
  clampS?: boolean;
  clampT?: boolean;
  /** Second diffuse stage. Set for WMO shaders that blend two textures. */
  texture2?: string | null;
  shader?: number;
};

export type MeshRef = {
  url: string;
  materials: MaterialDef[];
  bounds: Bounds;
  /** Present when the doodad has an in-file M2 sequence that should play. */
  animation?: string | null;
};

export type DoodadInstance = {
  model: string;
  matrix: number[];
  bounds: Bounds;
};

export type TerrainTile = {
  tileX: number;
  tileY: number;
  mesh: MeshRef;
  heightfield: string;
  liquid?: MeshRef | null;
};

export type WmoGroupRef = {
  mesh: MeshRef;
  collision: string;
};

export type WmoPlacement = {
  name: string;
  groups: WmoGroupRef[];
  doodads: DoodadInstance[];
};

export type Manifest = {
  version: 1;
  source: 'dalaran';
  spawn: { x: number; y: number; z: number; yaw: number };
  tiles: TerrainTile[];
  wmos: WmoPlacement[];
  models: Record<string, MeshRef>;
};

export const emptyBounds = (): Bounds => {
  return {
    min: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    max: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
  };
};

export const includePoint = (bounds: Bounds, x: number, y: number, z: number): void => {
  bounds.min[0] = Math.min(bounds.min[0], x);
  bounds.min[1] = Math.min(bounds.min[1], y);
  bounds.min[2] = Math.min(bounds.min[2], z);
  bounds.max[0] = Math.max(bounds.max[0], x);
  bounds.max[1] = Math.max(bounds.max[1], y);
  bounds.max[2] = Math.max(bounds.max[2], z);
};

export const boundsAreValid = (bounds: Bounds): boolean => {
  return bounds.min[0] <= bounds.max[0];
};

export const expandBounds = (bounds: Bounds, margin: number): Bounds => {
  return {
    min: [bounds.min[0] - margin, bounds.min[1] - margin, bounds.min[2] - margin],
    max: [bounds.max[0] + margin, bounds.max[1] + margin, bounds.max[2] + margin],
  };
};

export const pointInside = (bounds: Bounds, x: number, y: number, z: number): boolean => {
  if (x < bounds.min[0] || x > bounds.max[0]) {
    return false;
  }
  if (y < bounds.min[1] || y > bounds.max[1]) {
    return false;
  }
  if (z < bounds.min[2] || z > bounds.max[2]) {
    return false;
  }
  return true;
};
