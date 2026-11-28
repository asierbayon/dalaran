/** One ADT tile is 1600/3 yards. The world origin is the center of tile (32, 32). */
export const TILE_SIZE = 1600 / 3;
export const CHUNK_SIZE = TILE_SIZE / 16;
export const UNIT_SIZE = CHUNK_SIZE / 8;

export const tileIndex = (world: number): number => {
  return Math.floor(32 - world / TILE_SIZE);
};

export const tileOrigin = (tile: number): number => {
  return (32 - tile) * TILE_SIZE;
};

/**
 * Outer-grid index in an MCVT height array.
 * Rows run south (decreasing world Y) and columns run south (decreasing world X)
 * from the chunk's northwest corner stored in the MCNK header.
 */
export const outerIndex = (row: number, col: number): number => row * 17 + col;

export const innerIndex = (row: number, col: number): number => row * 17 + 9 + col;

export const vertexWorld = (
  baseX: number,
  baseY: number,
  baseZ: number,
  row: number,
  col: number,
  height: number,
): [number, number, number] => {
  return [baseX - col * UNIT_SIZE, baseY - row * UNIT_SIZE, baseZ + height];
};
