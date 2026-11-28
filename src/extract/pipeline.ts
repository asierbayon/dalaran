import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import {
  adtArchivePath,
  defaultDalaranTiles,
  NORTHREND_WDT,
  resolveChunkOrigin,
  tilesInWindow,
  tileWindowForBounds,
  unionTileWindow,
  type TileWindow,
} from '../coords';
import { doodadMatrix, multiplyMat4, placementMatrix, transformNormal, transformPoint, type Mat4 } from '../math';
import type { Bounds, Manifest, MaterialDef } from '../manifest';
import { boundsAreValid, emptyBounds, expandBounds, includePoint, pointInside } from '../manifest';
import { createMutableMesh, encodeMesh, finishMesh, pushVertex } from '../meshFormat';
import { parseAdt, parseWdt, type PlacedWmo } from '../parsers/adt';
import { decodeBlp, fitImage, type RgbaImage } from '../parsers/blp';
import { parseM2, skinPathFor } from '../parsers/m2';
import { MpqArchive, normalizeArchivePath, openMpqFile } from '../parsers/mpq';
import { doodadsForSet, GROUP_ANTIPORTAL, GROUP_NO_DRAW, parseWmoGroup, parseWmoRoot, triangleCollides, wmoBlendsSecondLayer, wmoGroupPath } from '../parsers/wmo';
import { extractCharacter } from '../extract/character';
import { clipFromM2, encodeClip } from '../doodadAnim';
import { encodeCollision } from '../game/collision';
import { liquidColor, meshFromLiquids } from '../liquid';
import { encodeHeightfield, meshFromChunks, type HeightChunk } from '../terrain';
import { alphasForChunk, bakeTileAtlas } from '../terrainBlend';

export type { TileWindow };
export { defaultDalaranTiles };

export type ExtractOptions = {
  client: string;
  outDir: string;
  locale?: string;
  tiles: TileWindow;
  textureSize: number;
  log?: (message: string) => void;
};

export type ExtractResult = {
  manifest: Manifest;
  warnings: string[];
  filesWritten: number;
};

const BASE_ARCHIVES = [
  'common.MPQ',
  'common-2.MPQ',
  'expansion.MPQ',
  'lichking.MPQ',
  'patch.MPQ',
  'patch-2.MPQ',
  'patch-3.MPQ',
];

const CITY_WMO = 'World\\wmo\\Northrend\\Dalaran\\ND_Dalaran.wmo';

/** MODF extents are the world AABB. A box that does not contain the placement origin is not that. */
export const extentsContainOrigin = (placement: PlacedWmo, slack = 50): boolean => {
  const [x, y, z] = placement.position;
  const min = placement.extentsMin;
  const max = placement.extentsMax;
  if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2]) {
    return false;
  }
  if (x < min[0] - slack || x > max[0] + slack) {
    return false;
  }
  if (y < min[1] - slack || y > max[1] + slack) {
    return false;
  }
  if (z < min[2] - slack || z > max[2] + slack) {
    return false;
  }
  return true;
};

/**
 * Doodads are kept when they sit in the transformed city mesh. MODF extents are
 * used only when they actually contain the placement origin; a local-space box
 * must not cull the whole city.
 */
export const cityCullBounds = (placements: PlacedWmo[], meshBounds: Bounds): Bounds => {
  if (boundsAreValid(meshBounds)) {
    return expandBounds(meshBounds, 40);
  }
  const fromExtents = emptyBounds();
  let trusted = false;
  for (const placement of placements) {
    if (!extentsContainOrigin(placement)) {
      continue;
    }
    trusted = true;
    includePoint(fromExtents, placement.extentsMin[0], placement.extentsMin[1], placement.extentsMin[2]);
    includePoint(fromExtents, placement.extentsMax[0], placement.extentsMax[1], placement.extentsMax[2]);
  }
  if (trusted && boundsAreValid(fromExtents)) {
    return expandBounds(fromExtents, 40);
  }
  const aroundOrigin = emptyBounds();
  for (const placement of placements) {
    includePoint(aroundOrigin, placement.position[0], placement.position[1], placement.position[2]);
  }
  if (!boundsAreValid(aroundOrigin)) {
    return { min: [-100, -100, -100], max: [100, 100, 500] };
  }
  return expandBounds(aroundOrigin, 800);
};

export const parseTileWindow = (value: string): TileWindow => {
  const parts = value.split(',');
  if (parts.length !== 2) {
    throw new Error('Use --tiles MINX-MAXX,MINY-MAXY (example 19-23,28-32)');
  }
  const range = (part: string): { min: number; max: number } => {
    const bits = part.split('-').map((item) => Number(item.trim()));
    if (bits.length === 1 && Number.isFinite(bits[0])) {
      return { min: bits[0] ?? 0, max: bits[0] ?? 0 };
    }
    if (bits.length === 2 && Number.isFinite(bits[0]) && Number.isFinite(bits[1])) {
      return { min: bits[0] ?? 0, max: bits[1] ?? 0 };
    }
    throw new Error(`Bad tile range "${part}"`);
  };
  const x = range(parts[0] ?? '');
  const y = range(parts[1] ?? '');
  return { minX: x.min, maxX: x.max, minY: y.min, maxY: y.max };
};

const findChild = (dir: string, name: string): string | null => {
  if (!fs.existsSync(dir)) {
    return null;
  }
  const wanted = name.toLowerCase();
  for (const entry of fs.readdirSync(dir)) {
    if (entry.toLowerCase() === wanted) {
      return path.join(dir, entry);
    }
  }
  return null;
};

const resolveDataDir = (client: string): string => {
  const data = path.join(client, 'Data');
  if (fs.existsSync(data) && fs.statSync(data).isDirectory()) {
    return data;
  }
  if (findChild(client, 'lichking.MPQ') || findChild(client, 'common.MPQ')) {
    return client;
  }
  throw new Error(
    `No Data directory at ${client}. Pass the Wrath 3.3.5a install folder (the one that contains Data/).`,
  );
};

const detectLocale = (dataDir: string, requested?: string): string | null => {
  if (requested) {
    return requested;
  }
  const names = fs.readdirSync(dataDir);
  for (const name of names) {
    if (!/^[a-z]{2}[a-z]{2}$/i.test(name)) {
      continue;
    }
    const localeDir = path.join(dataDir, name);
    if (!fs.statSync(localeDir).isDirectory()) {
      continue;
    }
    if (findChild(localeDir, `locale-${name}.MPQ`) || findChild(localeDir, `locale-${name}.mpq`)) {
      return name;
    }
  }
  return null;
};

class ArchiveChain {
  constructor(private readonly archives: MpqArchive[]) {}

  read(filePath: string): Uint8Array | null {
    const normalized = normalizeArchivePath(filePath);
    for (let i = this.archives.length - 1; i >= 0; i -= 1) {
      const archive = this.archives[i];
      if (!archive) {
        continue;
      }
      const data = archive.read(normalized);
      if (data) {
        return data;
      }
    }
    return null;
  }

  close(): void {
    for (const archive of this.archives) {
      archive.close();
    }
  }
}

const openChain = (dataDir: string, locale: string | null): ArchiveChain => {
  const files: string[] = [];
  for (const name of BASE_ARCHIVES) {
    const found = findChild(dataDir, name);
    if (found) {
      files.push(found);
    }
  }
  if (locale) {
    const localeDir = findChild(dataDir, locale) ?? path.join(dataDir, locale);
    const localeNames = [
      `locale-${locale}.MPQ`,
      `patch-${locale}.MPQ`,
      `patch-${locale}-2.MPQ`,
      `patch-${locale}-3.MPQ`,
    ];
    for (const name of localeNames) {
      const found = findChild(localeDir, name);
      if (found) {
        files.push(found);
      }
    }
  }
  if (files.length === 0) {
    throw new Error(`No MPQ archives found in ${dataDir}`);
  }
  if (!files.some((file) => path.basename(file).toLowerCase().includes('lichking'))) {
    throw new Error('lichking.MPQ was not found. This extractor expects a Wrath of the Lich King 3.3.5a client.');
  }
  return new ArchiveChain(files.map((file) => openMpqFile(file)));
};

const assetUrl = (kind: string, filePath: string, extension: string): string => {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const stripped = normalized.replace(/\.[a-z0-9]+$/, '');
  return `${kind}/${stripped}.${extension}`;
};

const writeBytes = (outDir: string, relative: string, data: Uint8Array): void => {
  const dest = path.join(outDir, relative);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, data);
};

const encodePng = (rgba: Uint8Array, width: number, height: number): Uint8Array => {
  const png = new PNG({ width, height });
  png.data = Buffer.from(rgba);
  return PNG.sync.write(png);
};

const faceNormal = (
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): [number, number, number] => {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  return [
    aby * acz - abz * acy,
    abz * acx - abx * acz,
    abx * acy - aby * acx,
  ];
};

type SpawnBin = { area: number; x: number; y: number; z: number };

export const extractDalaran = (options: ExtractOptions): ExtractResult => {
  const log = options.log ?? (() => undefined);
  const warnings: string[] = [];
  const dataDir = resolveDataDir(options.client);
  const locale = detectLocale(dataDir, options.locale);
  log(`Client data: ${dataDir}${locale ? ` (locale ${locale})` : ''}`);
  const chain = openChain(dataDir, locale);
  const textures = new Map<string, string | null>();
  const decodedTextures = new Map<string, RgbaImage | null>();
  let filesWritten = 0;
  const textureImage = (archivePath: string | null): RgbaImage | null => {
    if (!archivePath) {
      return null;
    }
    const key = normalizeArchivePath(archivePath).toLowerCase();
    if (decodedTextures.has(key)) {
      return decodedTextures.get(key) ?? null;
    }
    const raw = chain.read(archivePath);
    if (!raw) {
      warnings.push(`Missing texture ${archivePath}`);
      decodedTextures.set(key, null);
      return null;
    }
    try {
      const image = fitImage(decodeBlp(raw), options.textureSize);
      decodedTextures.set(key, image);
      return image;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'texture failed';
      warnings.push(`${archivePath}: ${message}`);
      decodedTextures.set(key, null);
      return null;
    }
  };
  const rememberTexture = (archivePath: string | null): string | null => {
    if (!archivePath) {
      return null;
    }
    const key = normalizeArchivePath(archivePath).toLowerCase();
    if (textures.has(key)) {
      return textures.get(key) ?? null;
    }
    const image = textureImage(archivePath);
    if (!image) {
      textures.set(key, null);
      return null;
    }
    const relative = assetUrl('textures', archivePath, 'png');
    writeBytes(options.outDir, relative, encodePng(image.rgba, image.width, image.height));
    filesWritten += 1;
    textures.set(key, relative);
    return relative;
  };

  const wdtBytes = chain.read(NORTHREND_WDT);
  const wdt = wdtBytes ? parseWdt(wdtBytes) : null;
  const tiles: Array<{
    tileX: number;
    tileY: number;
    parsed: ReturnType<typeof parseAdt>;
    mesh: { url: string; materials: MaterialDef[]; bounds: Bounds };
    heightfield: string;
    liquid: { url: string; materials: MaterialDef[]; bounds: Bounds } | null;
  }> = [];
  const loadedTiles = new Set<string>();
  const loadTile = (tileX: number, tileY: number): void => {
    const key = `${tileX}_${tileY}`;
    if (loadedTiles.has(key)) {
      return;
    }
    loadedTiles.add(key);
    if (wdt && !wdt.tiles[tileY]?.[tileX]) {
      return;
    }
    const archivePath = adtArchivePath(tileX, tileY);
    const raw = chain.read(archivePath);
    if (!raw) {
      return;
    }
    log(`ADT ${tileX},${tileY}`);
    const tile = parseAdt(raw);
    const chunkPixels = Math.max(8, Math.min(64, Math.floor(options.textureSize / 16)));
    const atlas = bakeTileAtlas(
      tile.chunks.map((chunk) => ({
        indexX: chunk.indexX,
        indexY: chunk.indexY,
        layers: chunk.layers.map((layer) => textureImage(tile.textures[layer.textureId] ?? null)),
        alphas: alphasForChunk(chunk),
      })),
      chunkPixels,
    );
    const atlasUrl = `textures/terrain/northrend_${tileX}_${tileY}.png`;
    writeBytes(options.outDir, atlasUrl, encodePng(atlas.rgba, atlas.width, atlas.height));
    filesWritten += 1;
    const heightChunks: HeightChunk[] = tile.chunks.map((chunk) => {
      const origin = resolveChunkOrigin(tileX, tileY, chunk.indexX, chunk.indexY, chunk.baseX, chunk.baseY);
      return {
        baseX: origin.x,
        baseY: origin.y,
        baseZ: chunk.baseZ,
        holes: chunk.holes,
        heights: chunk.heights,
        texture: atlasUrl,
        indexX: chunk.indexX,
        indexY: chunk.indexY,
      };
    });
    const built = meshFromChunks(heightChunks, { atlas: true });
    const materials: MaterialDef[] = [{
      texture: atlasUrl,
      twoSided: false,
      blend: 'opaque',
      unlit: false,
      color: [1, 1, 1],
    }];
    const meshUrl = `terrain/northrend_${tileX}_${tileY}.dmsh`;
    const heightUrl = `terrain/northrend_${tileX}_${tileY}.dhgt`;
    writeBytes(options.outDir, meshUrl, encodeMesh(built.mesh));
    writeBytes(options.outDir, heightUrl, encodeHeightfield(heightChunks));
    filesWritten += 2;
    let liquid: { url: string; materials: MaterialDef[]; bounds: Bounds } | null = null;
    if (tile.liquids.length > 0) {
      const liquidMesh = meshFromLiquids(tileX, tileY, tile.liquids);
      if (liquidMesh.indices.length > 0) {
        const liquidUrl = `terrain/northrend_${tileX}_${tileY}.liquid.dmsh`;
        writeBytes(options.outDir, liquidUrl, encodeMesh(liquidMesh));
        filesWritten += 1;
        const liquidType = tile.liquids[0]?.instances[0]?.liquidType ?? 1;
        liquid = {
          url: liquidUrl,
          materials: [{
            texture: null,
            twoSided: false,
            blend: 'blend',
            unlit: true,
            color: liquidColor(liquidType),
          }],
          bounds: liquidMesh.bounds,
        };
      }
    }
    tiles.push({
      tileX,
      tileY,
      parsed: tile,
      mesh: { url: meshUrl, materials, bounds: built.mesh.bounds },
      heightfield: heightUrl,
      liquid,
    });
  };
  for (const [tileX, tileY] of tilesInWindow(options.tiles, wdt)) {
    loadTile(tileX, tileY);
  }
  if (tiles.length === 0) {
    chain.close();
    const fallback = defaultDalaranTiles();
    throw new Error(
      `No Northrend ADTs were found in the tile window ${options.tiles.minX}-${options.tiles.maxX},${options.tiles.minY}-${options.tiles.maxY}. The derived Dalaran window is ${fallback.minX}-${fallback.maxX},${fallback.minY}-${fallback.maxY}.`,
    );
  }

  const collectPlacements = (): PlacedWmo[] => {
    const found: PlacedWmo[] = [];
    for (const tile of tiles) {
      for (const placement of tile.parsed.wmoPlacements) {
        if (!placement.path.toLowerCase().includes('dalaran')) {
          continue;
        }
        found.push(placement);
      }
    }
    return found;
  };
  let placements = collectPlacements();
  let cover = options.tiles;
  for (const placement of placements) {
    if (!extentsContainOrigin(placement)) {
      continue;
    }
    cover = unionTileWindow(
      cover,
      tileWindowForBounds(
        placement.extentsMin[0],
        placement.extentsMax[0],
        placement.extentsMin[1],
        placement.extentsMax[1],
      ),
    );
  }
  if (
    cover.minX !== options.tiles.minX ||
    cover.maxX !== options.tiles.maxX ||
    cover.minY !== options.tiles.minY ||
    cover.maxY !== options.tiles.maxY
  ) {
    log(`Tile window widened to ${cover.minX}-${cover.maxX},${cover.minY}-${cover.maxY} to cover the city WMO.`);
    for (const [tileX, tileY] of tilesInWindow(cover, wdt)) {
      loadTile(tileX, tileY);
    }
    placements = collectPlacements();
  }
  if (placements.length === 0 && chain.read(CITY_WMO)) {
    warnings.push(`${CITY_WMO} exists in the client but no scanned ADT places it. Widen --tiles.`);
  }
  if (placements.length === 0) {
    warnings.push('No Dalaran WMO placement was found in the scanned tiles.');
  }

  const meshCityBounds = emptyBounds();
  const models: Manifest['models'] = {};
  const modelBounds = new Map<string, Bounds>();

  const ensureModel = (archivePath: string): string | null => {
    const key = normalizeArchivePath(archivePath);
    const url = assetUrl('models', key, 'dmsh');
    if (models[url]) {
      return url;
    }
    const raw = chain.read(key);
    if (!raw) {
      warnings.push(`Missing model ${key}`);
      return null;
    }
    let skin: Uint8Array | null = null;
    try {
      skin = chain.read(skinPathFor(key));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'skin failed';
      warnings.push(`${key}: ${message}`);
    }
    let parsed;
    try {
      parsed = parseM2(raw, skin);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'model failed';
      warnings.push(`${key}: ${message}`);
      return null;
    }
    const mesh = createMutableMesh();
    const materials: MaterialDef[] = [];
    const materialIndex = new Map<string, number>();
    const skinWeights: number[] = [];
    const skinBones: number[] = [];
    for (const batch of parsed.batches) {
      const signature = `${batch.texture ?? ''}|${batch.blend}|${batch.unlit}`;
      let index = materialIndex.get(signature);
      if (index === undefined) {
        index = materials.length;
        materialIndex.set(signature, index);
        materials.push({
          texture: rememberTexture(batch.texture),
          twoSided: batch.twoSided,
          blend: batch.blend,
          unlit: batch.unlit || !batch.texture,
          color: batch.texture ? [1, 1, 1] : [0.62, 0.58, 0.5],
        });
      }
      const indexStart = mesh.indices.length;
      for (let i = 0; i < batch.indexCount; i += 3) {
        const ia = parsed.indices[batch.indexStart + i] ?? 0;
        const ib = parsed.indices[batch.indexStart + i + 1] ?? 0;
        const ic = parsed.indices[batch.indexStart + i + 2] ?? 0;
        const ids = [ia, ib, ic];
        const written: number[] = [];
        for (const id of ids) {
          written.push(pushVertex(
            mesh,
            parsed.positions[id * 3] ?? 0,
            parsed.positions[id * 3 + 1] ?? 0,
            parsed.positions[id * 3 + 2] ?? 0,
            parsed.normals[id * 3] ?? 0,
            parsed.normals[id * 3 + 1] ?? 0,
            parsed.normals[id * 3 + 2] ?? 1,
            parsed.uvs[id * 2] ?? 0,
            parsed.uvs[id * 2 + 1] ?? 0,
          ));
          for (let influence = 0; influence < 4; influence += 1) {
            skinWeights.push(parsed.boneWeights[id * 4 + influence] ?? 0);
            skinBones.push(parsed.boneIndices[id * 4 + influence] ?? 0);
          }
        }
        mesh.indices.push(written[0] ?? 0, written[1] ?? 0, written[2] ?? 0);
      }
      if (mesh.indices.length > indexStart) {
        mesh.batches.push({
          indexStart,
          indexCount: mesh.indices.length - indexStart,
          material: index,
        });
      }
    }
    const finished = finishMesh(mesh);
    if (finished.indices.length === 0) {
      warnings.push(`Model ${key} has no triangles`);
      return null;
    }
    writeBytes(options.outDir, url, encodeMesh(finished));
    filesWritten += 1;
    let animation: string | null = null;
    const motion = clipFromM2(raw);
    if (motion && skinWeights.length === (finished.positions.length / 3) * 4) {
      const animUrl = url.replace(/\.dmsh$/, '.danim');
      writeBytes(options.outDir, animUrl, encodeClip({
        duration: motion.duration,
        bones: motion.bones,
        weights: Uint8Array.from(skinWeights),
        indices: Uint8Array.from(skinBones),
      }));
      filesWritten += 1;
      animation = animUrl;
    }
    models[url] = { url, materials, bounds: finished.bounds, animation };
    modelBounds.set(url, finished.bounds);
    return url;
  };

  const spawnBins = new Map<number, SpawnBin>();
  const noteFloor = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): void => {
    const area = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) * 0.5;
    if (area < 0.05) {
      return;
    }
    const x = (ax + bx + cx) / 3;
    const y = (ay + by + cy) / 3;
    const z = (az + bz + cz) / 3;
    const bucket = Math.round(z / 2);
    const existing = spawnBins.get(bucket);
    if (!existing) {
      spawnBins.set(bucket, { area, x: x * area, y: y * area, z: z * area });
      return;
    }
    existing.area += area;
    existing.x += x * area;
    existing.y += y * area;
    existing.z += z * area;
  };

  const wmos: Manifest['wmos'] = [];
  for (const placement of placements) {
    log(`WMO ${placement.path}`);
    const rootBytes = chain.read(placement.path);
    if (!rootBytes) {
      warnings.push(`Missing WMO ${placement.path}`);
      continue;
    }
    const root = parseWmoRoot(rootBytes);
    const matrix = placementMatrix(placement.position, placement.rotation, 1);
    const groups = [];
    for (let groupIndex = 0; groupIndex < root.groupCount; groupIndex += 1) {
      const groupPath = wmoGroupPath(placement.path, groupIndex);
      const groupBytes = chain.read(groupPath);
      if (!groupBytes) {
        warnings.push(`Missing WMO group ${groupPath}`);
        continue;
      }
      let group;
      try {
        group = parseWmoGroup(groupBytes);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'group failed';
        warnings.push(`${groupPath}: ${message}`);
        continue;
      }
      if ((group.flags & GROUP_ANTIPORTAL) !== 0) {
        continue;
      }
      const hideRender = (group.flags & GROUP_NO_DRAW) !== 0;
      const mesh = createMutableMesh();
      const collision: Array<{
        ax: number; ay: number; az: number;
        bx: number; by: number; bz: number;
        cx: number; cy: number; cz: number;
        walkable: boolean;
      }> = [];
      const materials: MaterialDef[] = [];
      const materialUse = new Map<number, number>();
      const writeSecondUv = group.uvs2 !== null || root.materials.some((material) => wmoBlendsSecondLayer(material.shader, material.texture2));
      const triCount = Math.floor(group.indices.length / 3);
      const batchOf = new Map<number, number>();
      if (group.batches.length > 0) {
        for (const batch of group.batches) {
          const startTri = Math.floor(batch.indexStart / 3);
          const endTri = Math.floor((batch.indexStart + batch.indexCount) / 3);
          for (let tri = startTri; tri < endTri; tri += 1) {
            batchOf.set(tri, batch.materialId);
          }
        }
      }
      for (let tri = 0; tri < triCount; tri += 1) {
        const ia = group.indices[tri * 3] ?? 0;
        const ib = group.indices[tri * 3 + 1] ?? 0;
        const ic = group.indices[tri * 3 + 2] ?? 0;
        const pa = transformPoint(matrix, group.vertices[ia * 3] ?? 0, group.vertices[ia * 3 + 1] ?? 0, group.vertices[ia * 3 + 2] ?? 0);
        const pb = transformPoint(matrix, group.vertices[ib * 3] ?? 0, group.vertices[ib * 3 + 1] ?? 0, group.vertices[ib * 3 + 2] ?? 0);
        const pc = transformPoint(matrix, group.vertices[ic * 3] ?? 0, group.vertices[ic * 3 + 1] ?? 0, group.vertices[ic * 3 + 2] ?? 0);
        const na = transformNormal(matrix, group.normals[ia * 3] ?? 0, group.normals[ia * 3 + 1] ?? 0, group.normals[ia * 3 + 2] ?? 1);
        let geo = faceNormal(pa[0], pa[1], pa[2], pb[0], pb[1], pb[2], pc[0], pc[1], pc[2]);
        const gLen = Math.hypot(geo[0], geo[1], geo[2]) || 1;
        if (geo[0] * na[0] + geo[1] * na[1] + geo[2] * na[2] < 0) {
          geo = [-geo[0], -geo[1], -geo[2]];
        }
        const nz = geo[2] / gLen;
        const flags = group.triangleFlags[tri] ?? 0;
        const materialId = batchOf.get(tri) ?? group.triangleMaterials[tri] ?? 0;
        const collides = triangleCollides(flags) || materialId === 0xff;
        if (collides) {
          const walkable = nz > 0.5;
          const ordered = geo[2] >= 0
            ? { a: pa, b: pb, c: pc }
            : { a: pa, b: pc, c: pb };
          collision.push({
            ax: ordered.a[0], ay: ordered.a[1], az: ordered.a[2],
            bx: ordered.b[0], by: ordered.b[1], bz: ordered.b[2],
            cx: ordered.c[0], cy: ordered.c[1], cz: ordered.c[2],
            walkable,
          });
          if (walkable) {
            noteFloor(
              ordered.a[0], ordered.a[1], ordered.a[2],
              ordered.b[0], ordered.b[1], ordered.b[2],
              ordered.c[0], ordered.c[1], ordered.c[2],
            );
          }
        }
        const renderFace = !hideRender && materialId !== 0xff && ((flags & 0x20) !== 0 || group.triangleFlags.length === 0);
        if (!renderFace) {
          continue;
        }
        let slot = materialUse.get(materialId);
        if (slot === undefined) {
          const source = root.materials[materialId];
          slot = materials.length;
          materialUse.set(materialId, slot);
          const second = wmoBlendsSecondLayer(source?.shader ?? 0, source?.texture2 ?? null);
          materials.push({
            texture: rememberTexture(source?.texture ?? null),
            twoSided: source?.twoSided ?? true,
            blend: source?.blend ?? 'opaque',
            unlit: true,
            color: [1, 1, 1],
            clampS: source?.clampS ?? false,
            clampT: source?.clampT ?? false,
            texture2: second ? rememberTexture(source?.texture2 ?? null) : null,
            shader: source?.shader ?? 0,
          });
        }
        const color = group.colors;
        const sourceMaterial = root.materials[materialId];
        const secondLayer = wmoBlendsSecondLayer(sourceMaterial?.shader ?? 0, sourceMaterial?.texture2 ?? null);
        const alphaFor = (vertex: number): number => {
          if (secondLayer) {
            return group.blendWeights?.[vertex] ?? 0;
          }
          return color?.[vertex * 4 + 3] ?? 255;
        };
        const uv2For = (vertex: number): [number, number] | [undefined, undefined] => {
          if (!writeSecondUv) {
            return [undefined, undefined];
          }
          const set = group.uvs2 ?? group.uvs;
          return [set[vertex * 2] ?? 0, set[vertex * 2 + 1] ?? 0];
        };
        const [ua2, va2] = uv2For(ia);
        const va = pushVertex(
          mesh, pa[0], pa[1], pa[2], na[0], na[1], na[2],
          group.uvs[ia * 2] ?? 0, group.uvs[ia * 2 + 1] ?? 0,
          color?.[ia * 4] ?? 255, color?.[ia * 4 + 1] ?? 255, color?.[ia * 4 + 2] ?? 255, alphaFor(ia),
          ua2, va2,
        );
        const nb = transformNormal(matrix, group.normals[ib * 3] ?? 0, group.normals[ib * 3 + 1] ?? 0, group.normals[ib * 3 + 2] ?? 1);
        const nc = transformNormal(matrix, group.normals[ic * 3] ?? 0, group.normals[ic * 3 + 1] ?? 0, group.normals[ic * 3 + 2] ?? 1);
        const [ub2, vb2] = uv2For(ib);
        const [uc2, vc2] = uv2For(ic);
        const vb = pushVertex(
          mesh, pb[0], pb[1], pb[2], nb[0], nb[1], nb[2],
          group.uvs[ib * 2] ?? 0, group.uvs[ib * 2 + 1] ?? 0,
          color?.[ib * 4] ?? 255, color?.[ib * 4 + 1] ?? 255, color?.[ib * 4 + 2] ?? 255, alphaFor(ib),
          ub2, vb2,
        );
        const vc = pushVertex(
          mesh, pc[0], pc[1], pc[2], nc[0], nc[1], nc[2],
          group.uvs[ic * 2] ?? 0, group.uvs[ic * 2 + 1] ?? 0,
          color?.[ic * 4] ?? 255, color?.[ic * 4 + 1] ?? 255, color?.[ic * 4 + 2] ?? 255, alphaFor(ic),
          uc2, vc2,
        );
        const indexStart = mesh.indices.length;
        mesh.indices.push(va, vb, vc);
        const last = mesh.batches[mesh.batches.length - 1];
        if (last && last.material === slot && last.indexStart + last.indexCount === indexStart) {
          last.indexCount += 3;
        } else {
          mesh.batches.push({ indexStart, indexCount: 3, material: slot });
        }
      }
      const safeName = placement.path.replace(/\\/g, '/').replace(/\//g, '_').replace(/\.wmo$/i, '');
      const meshUrl = `wmo/${safeName}_${placement.uniqueId}_g${groupIndex.toString().padStart(3, '0')}.dmsh`;
      const collisionUrl = `wmo/${safeName}_${placement.uniqueId}_g${groupIndex.toString().padStart(3, '0')}.dcol`;
      const finished = finishMesh(mesh);
      if (boundsAreValid(finished.bounds)) {
        includePoint(meshCityBounds, finished.bounds.min[0], finished.bounds.min[1], finished.bounds.min[2]);
        includePoint(meshCityBounds, finished.bounds.max[0], finished.bounds.max[1], finished.bounds.max[2]);
      }
      if (finished.indices.length > 0) {
        writeBytes(options.outDir, meshUrl, encodeMesh(finished));
        filesWritten += 1;
      }
      writeBytes(options.outDir, collisionUrl, encodeCollision(collision));
      filesWritten += 1;
      groups.push({
        mesh: { url: meshUrl, materials, bounds: finished.bounds },
        collision: collisionUrl,
      });
    }
    const doodadBounds = cityCullBounds(placements, meshCityBounds);
    const doodads = [];
    for (const doodad of doodadsForSet(root, placement.doodadSet)) {
      if (!doodad.path) {
        continue;
      }
      const local = doodadMatrix(doodad.position, doodad.quaternion, doodad.scale);
      const worldMatrix = multiplyMat4(matrix, local);
      const [wx, wy, wz] = transformPoint(worldMatrix, 0, 0, 0);
      if (!pointInside(doodadBounds, wx, wy, wz)) {
        continue;
      }
      const model = ensureModel(doodad.path);
      if (!model) {
        continue;
      }
      const bounds = transformedBounds(modelBounds.get(model), worldMatrix);
      doodads.push({ model, matrix: Array.from(worldMatrix), bounds });
    }
    wmos.push({ name: placement.path, groups, doodads });
  }

  const mapDoodadBounds = cityCullBounds(placements, meshCityBounds);
  for (const tile of tiles) {
    for (const doodad of tile.parsed.doodads) {
      if (!pointInside(mapDoodadBounds, doodad.position[0], doodad.position[1], doodad.position[2])) {
        continue;
      }
      const model = ensureModel(doodad.path);
      if (!model) {
        continue;
      }
      const worldMatrix = placementMatrix(doodad.position, doodad.rotation, doodad.scale);
      const host = wmos[0];
      if (!host) {
        continue;
      }
      host.doodads.push({
        model,
        matrix: Array.from(worldMatrix),
        bounds: transformedBounds(modelBounds.get(model), worldMatrix),
      });
    }
  }

  const cityBounds = boundsAreValid(meshCityBounds) ? meshCityBounds : mapDoodadBounds;
  let spawn = { x: (cityBounds.min[0] + cityBounds.max[0]) / 2, y: (cityBounds.min[1] + cityBounds.max[1]) / 2, z: cityBounds.min[2] + 1, yaw: 0 };
  let best: SpawnBin | null = null;
  for (const bin of spawnBins.values()) {
    if (!best || bin.area > best.area) {
      best = bin;
    }
  }
  if (best && best.area > 0) {
    spawn = {
      x: best.x / best.area,
      y: best.y / best.area,
      z: best.z / best.area + 0.2,
      yaw: 0,
    };
  }

  const manifest: Manifest = {
    version: 1,
    source: 'dalaran',
    spawn,
    tiles: tiles.map((tile) => ({
      tileX: tile.tileX,
      tileY: tile.tileY,
      mesh: tile.mesh,
      heightfield: tile.heightfield,
      liquid: tile.liquid,
    })),
    wmos,
    models,
  };
  writeBytes(options.outDir, 'manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));
  filesWritten += 1;
  const characterWarnings = extractCharacter(
    (archivePath) => chain.read(archivePath),
    (relative, data) => {
      writeBytes(options.outDir, relative, data);
      filesWritten += 1;
    },
  );
  warnings.push(...characterWarnings);
  chain.close();
  log(`Wrote ${filesWritten} files to ${options.outDir}`);
  for (const warning of warnings) {
    log(`warning: ${warning}`);
  }
  return { manifest, warnings, filesWritten };
};

const transformedBounds = (bounds: Bounds | undefined, matrix: Mat4): Bounds => {
  const out = emptyBounds();
  if (!bounds || !boundsAreValid(bounds)) {
    const origin = transformPoint(matrix, 0, 0, 0);
    includePoint(out, origin[0], origin[1], origin[2]);
    return out;
  }
  const xs = [bounds.min[0], bounds.max[0]];
  const ys = [bounds.min[1], bounds.max[1]];
  const zs = [bounds.min[2], bounds.max[2]];
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const point = transformPoint(matrix, x, y, z);
        includePoint(out, point[0], point[1], point[2]);
      }
    }
  }
  return out;
};
