/** One ADT tile is 1600/3 yards. The world origin is the center of tile (32, 32). */
export const TILE_SIZE = 1600 / 3;
export const CHUNK_SIZE = TILE_SIZE / 16;
export const UNIT_SIZE = CHUNK_SIZE / 8;

export type TileWindow = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
};

/**
 * Public Wrath teleport for Dalaran on map 571, from the AzerothCore / TrinityCore
 * game-teleport tables. Not taken from a client extract.
 */
export const DALARAN_ANCHOR = { x: 5804.15, y: 624.771, z: 647.767 };

/** Yards around the anchor. Covers the island and the ADTs the city WMO straddles. */
export const DALARAN_TILE_MARGIN = 1200;

export const tileIndex = (world: number): number => {
  return Math.floor(32 - world / TILE_SIZE);
};

export const tileOrigin = (tile: number): number => {
  return (32 - tile) * TILE_SIZE;
};

/** Northwest corner of a chunk. Index 0 is that corner; indices increase south and east. */
export const chunkOrigin = (tileX: number, tileY: number, indexX: number, indexY: number): [number, number] => {
  return [tileOrigin(tileX) - indexX * CHUNK_SIZE, tileOrigin(tileY) - indexY * CHUNK_SIZE];
};

/**
 * Header XY is authoritative when it agrees with the tile and chunk indices.
 * Retail headers are sometimes a fraction of a yard off; a header in the wrong
 * chunk (or left at zero) is replaced by the index-derived corner. Z stays the header.
 */
export const resolveChunkOrigin = (
  tileX: number,
  tileY: number,
  indexX: number,
  indexY: number,
  headerX: number,
  headerY: number,
): { x: number; y: number; fromHeader: boolean } => {
  const [computedX, computedY] = chunkOrigin(tileX, tileY, indexX, indexY);
  const driftX = Math.abs(headerX - computedX);
  const driftY = Math.abs(headerY - computedY);
  if (driftX <= CHUNK_SIZE * 0.5 && driftY <= CHUNK_SIZE * 0.5) {
    return { x: headerX, y: headerY, fromHeader: true };
  }
  return { x: computedX, y: computedY, fromHeader: false };
};

const clampTile = (tile: number): number => {
  if (tile < 0) {
    return 0;
  }
  if (tile > 63) {
    return 63;
  }
  return tile;
};

/** Every ADT the world-space box overlaps. X and Y are not swapped. */
export const tileWindowForBounds = (minX: number, maxX: number, minY: number, maxY: number): TileWindow => {
  const lowX = Math.min(minX, maxX);
  const highX = Math.max(minX, maxX);
  const lowY = Math.min(minY, maxY);
  const highY = Math.max(minY, maxY);
  return {
    minX: clampTile(tileIndex(highX)),
    maxX: clampTile(tileIndex(lowX)),
    minY: clampTile(tileIndex(highY)),
    maxY: clampTile(tileIndex(lowY)),
  };
};

export const defaultDalaranTiles = (): TileWindow => {
  return tileWindowForBounds(
    DALARAN_ANCHOR.x - DALARAN_TILE_MARGIN,
    DALARAN_ANCHOR.x + DALARAN_TILE_MARGIN,
    DALARAN_ANCHOR.y - DALARAN_TILE_MARGIN,
    DALARAN_ANCHOR.y + DALARAN_TILE_MARGIN,
  );
};

export const unionTileWindow = (left: TileWindow, right: TileWindow): TileWindow => {
  return {
    minX: Math.min(left.minX, right.minX),
    maxX: Math.max(left.maxX, right.maxX),
    minY: Math.min(left.minY, right.minY),
    maxY: Math.max(left.maxY, right.maxY),
  };
};

export const adtArchivePath = (tileX: number, tileY: number): string => {
  return `World\\Maps\\Northrend\\Northrend_${tileX}_${tileY}.adt`;
};

export const NORTHREND_WDT = 'World\\Maps\\Northrend\\Northrend.wdt';

export type TileFlags = { tiles: boolean[][] };

/** Tiles in the window that the WDT says exist. A missing WDT keeps the whole window. */
export const tilesInWindow = (window: TileWindow, wdt: TileFlags | null): Array<[number, number]> => {
  const chosen: Array<[number, number]> = [];
  for (let tileX = window.minX; tileX <= window.maxX; tileX += 1) {
    for (let tileY = window.minY; tileY <= window.maxY; tileY += 1) {
      if (wdt && !wdt.tiles[tileY]?.[tileX]) {
        continue;
      }
      chosen.push([tileX, tileY]);
    }
  }
  return chosen;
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
