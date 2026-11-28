export type Solid = {
  min: [number, number, number];
  max: [number, number, number];
  color: [number, number, number];
};

export type CourtyardTriangle = {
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
  color: [number, number, number];
};

/** A small violet plaza used when Dalaran has not been extracted. */
export const courtyardSolids = (): Solid[] => {
  const violet: [number, number, number] = [0.28, 0.18, 0.48];
  const gold: [number, number, number] = [0.78, 0.66, 0.34];
  const stone: [number, number, number] = [0.42, 0.36, 0.62];
  const solids: Solid[] = [
    { min: [-16, -16, -1], max: [16, 16, 0], color: violet },
    { min: [15, -16, 0], max: [16, -2.2, 4], color: gold },
    { min: [15, 2.2, 0], max: [16, 16, 4], color: gold },
    { min: [-16, -16, 0], max: [-15, 16, 4], color: gold },
    { min: [-16, 15, 0], max: [16, 16, 4], color: gold },
    { min: [-16, -16, 0], max: [16, -15, 4], color: gold },
    { min: [2, -2.2, 0], max: [4.2, 2.2, 0.2], color: stone },
    { min: [3.2, -2.2, 0], max: [5.4, 2.2, 0.4], color: stone },
    { min: [4.4, -3, 0], max: [10, 3, 0.6], color: stone },
    { min: [-2, -2, 0], max: [2, 2, 1.2], color: gold },
  ];
  return solids;
};

const addFace = (
  triangles: CourtyardTriangle[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
  walkable: boolean,
  color: [number, number, number],
): void => {
  triangles.push({
    ax: a[0], ay: a[1], az: a[2],
    bx: b[0], by: b[1], bz: b[2],
    cx: c[0], cy: c[1], cz: c[2],
    walkable,
    color,
  });
  triangles.push({
    ax: a[0], ay: a[1], az: a[2],
    bx: c[0], by: c[1], bz: c[2],
    cx: d[0], cy: d[1], cz: d[2],
    walkable,
    color,
  });
};

export const courtyardTriangles = (solids: Solid[] = courtyardSolids()): CourtyardTriangle[] => {
  const triangles: CourtyardTriangle[] = [];
  for (const solid of solids) {
    const [x0, y0, z0] = solid.min;
    const [x1, y1, z1] = solid.max;
    addFace(triangles, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], true, solid.color);
    addFace(triangles, [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], false, solid.color);
    addFace(triangles, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], false, solid.color);
    addFace(triangles, [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], false, solid.color);
    addFace(triangles, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], false, solid.color);
    addFace(triangles, [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], false, solid.color);
  }
  return triangles;
};

export const COURTYARD_SPAWN = { x: -6, y: 0, z: 0.05, yaw: 0 };
