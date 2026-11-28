import { Reader, chunkByMagic, readChunks } from '../binary';
import { parseMh2o, type LiquidChunk } from '../liquid';

export type Vec3 = [number, number, number];

export type PlacedModel = {
  path: string;
  uniqueId: number;
  position: Vec3;
  rotation: Vec3;
  scale: number;
};

export type PlacedWmo = {
  path: string;
  uniqueId: number;
  position: Vec3;
  rotation: Vec3;
  doodadSet: number;
  nameSet: number;
  extentsMin: Vec3;
  extentsMax: Vec3;
};

export type AdtLayer = {
  textureId: number;
  flags: number;
  alphaOffset: number;
  effectId: number;
};

export type MapChunk = {
  indexX: number;
  indexY: number;
  areaId: number;
  holes: number;
  /** MCNK flags. 0x8000 means 4-bit alpha maps are already 64×64. */
  flags: number;
  /** Header order is Z, X, Y. X/Y are the northwest corner, Z is the base height. */
  baseX: number;
  baseY: number;
  baseZ: number;
  heights: Float32Array;
  /** First texture layer. Later layers blend through `layers` and `alpha`. */
  texture: string | null;
  layers: AdtLayer[];
  /** MCAL payload. Its chunk size field is ignored in favor of the header's sizeAlpha. */
  alpha: Uint8Array;
};

export type AdtTile = {
  textures: string[];
  models: string[];
  wmos: string[];
  doodads: PlacedModel[];
  wmoPlacements: PlacedWmo[];
  chunks: MapChunk[];
  liquids: LiquidChunk[];
};

const stringBlock = (data: Uint8Array): string[] => {
  const names: string[] = [];
  const reader = new Reader(data);
  let offset = 0;
  while (offset < data.length) {
    if (data[offset] === 0) {
      offset += 1;
      continue;
    }
    const name = reader.cString(offset);
    names.push(name);
    offset += name.length + 1;
  }
  return names;
};

const offsetsOf = (data: Uint8Array): number[] => {
  const reader = new Reader(data);
  const offsets: number[] = [];
  for (let i = 0; i + 4 <= data.length; i += 4) {
    offsets.push(reader.u32(i));
  }
  return offsets;
};

/**
 * Subchunks follow the 128-byte header. The MCAL size field is often wrong;
 * the client uses sizeAlpha from the header instead.
 */
const readMcnkChildren = (body: Uint8Array, sizeAlpha: number): ReturnType<typeof readChunks> => {
  const reader = new Reader(body);
  const children: ReturnType<typeof readChunks> = [];
  let offset = 128;
  while (offset + 8 <= body.length) {
    const magic = String.fromCharCode(
      body[offset] ?? 0,
      body[offset + 1] ?? 0,
      body[offset + 2] ?? 0,
      body[offset + 3] ?? 0,
    );
    let size = reader.u32(offset + 4);
    if (magic === 'MCAL' && sizeAlpha > 0) {
      size = sizeAlpha;
    }
    const start = offset + 8;
    const end = start + size;
    if (end > body.length) {
      break;
    }
    children.push({ magic, data: body.subarray(start, end) });
    offset = end;
  }
  return children;
};

const nameAt = (block: Uint8Array, names: string[], offsets: number[], index: number): string => {
  const offset = offsets[index];
  if (offset === undefined) {
    return '';
  }
  return new Reader(block).cString(offset) || names[index] || '';
};

/**
 * WotLK ADT (v18). Subchunks inside each MCNK are scanned after the 128-byte
 * header, which avoids the "offset relative to chunk vs data" ambiguity.
 */
export const parseAdt = (data: Uint8Array): AdtTile => {
  const chunks = readChunks(data);
  const mtex = chunkByMagic(chunks, 'MTEX');
  const mmdx = chunkByMagic(chunks, 'MMDX');
  const mmid = chunkByMagic(chunks, 'MMID');
  const mwmo = chunkByMagic(chunks, 'MWMO');
  const mwid = chunkByMagic(chunks, 'MWID');
  const mddf = chunkByMagic(chunks, 'MDDF');
  const modf = chunkByMagic(chunks, 'MODF');
  const textures = mtex ? stringBlock(mtex.data) : [];
  const modelBlock = mmdx?.data ?? new Uint8Array();
  const wmoBlock = mwmo?.data ?? new Uint8Array();
  const modelNames = mmdx ? stringBlock(mmdx.data) : [];
  const wmoNames = mwmo ? stringBlock(mwmo.data) : [];
  const modelOffsets = mmid ? offsetsOf(mmid.data) : [];
  const wmoOffsets = mwid ? offsetsOf(mwid.data) : [];
  const doodads: PlacedModel[] = [];
  if (mddf) {
    const reader = new Reader(mddf.data);
    for (let offset = 0; offset + 36 <= mddf.data.length; offset += 36) {
      const nameId = reader.u32(offset);
      doodads.push({
        path: nameAt(modelBlock, modelNames, modelOffsets, nameId),
        uniqueId: reader.u32(offset + 4),
        position: [reader.f32(offset + 8), reader.f32(offset + 12), reader.f32(offset + 16)],
        rotation: [reader.f32(offset + 20), reader.f32(offset + 24), reader.f32(offset + 28)],
        scale: reader.u16(offset + 32) / 1024,
      });
    }
  }
  const wmoPlacements: PlacedWmo[] = [];
  if (modf) {
    const reader = new Reader(modf.data);
    for (let offset = 0; offset + 64 <= modf.data.length; offset += 64) {
      const nameId = reader.u32(offset);
      wmoPlacements.push({
        path: nameAt(wmoBlock, wmoNames, wmoOffsets, nameId),
        uniqueId: reader.u32(offset + 4),
        position: [reader.f32(offset + 8), reader.f32(offset + 12), reader.f32(offset + 16)],
        rotation: [reader.f32(offset + 20), reader.f32(offset + 24), reader.f32(offset + 28)],
        extentsMin: [reader.f32(offset + 32), reader.f32(offset + 36), reader.f32(offset + 40)],
        extentsMax: [reader.f32(offset + 44), reader.f32(offset + 48), reader.f32(offset + 52)],
        doodadSet: reader.u16(offset + 58),
        nameSet: reader.u16(offset + 60),
      });
    }
  }
  const mapChunks: MapChunk[] = [];
  for (const chunk of chunks) {
    if (chunk.magic !== 'MCNK' || chunk.data.length < 128) {
      continue;
    }
    const reader = new Reader(chunk.data);
    const flags = reader.u32(0);
    const indexX = reader.u32(4);
    const indexY = reader.u32(8);
    const areaId = reader.u32(0x34);
    const holes = reader.u16(0x3c);
    const sizeAlpha = reader.u32(0x28);
    const baseZ = reader.f32(0x68);
    const baseX = reader.f32(0x6c);
    const baseY = reader.f32(0x70);
    const sub = readMcnkChildren(chunk.data, sizeAlpha);
    const mcvt = chunkByMagic(sub, 'MCVT');
    const mcly = chunkByMagic(sub, 'MCLY');
    const mcal = chunkByMagic(sub, 'MCAL');
    const heights = new Float32Array(145);
    if (mcvt) {
      const heightReader = new Reader(mcvt.data);
      const count = Math.min(145, Math.floor(mcvt.data.length / 4));
      for (let i = 0; i < count; i += 1) {
        heights[i] = heightReader.f32(i * 4);
      }
    }
    const layers: AdtLayer[] = [];
    if (mcly) {
      const layerReader = new Reader(mcly.data);
      for (let offset = 0; offset + 16 <= mcly.data.length; offset += 16) {
        layers.push({
          textureId: layerReader.u32(offset),
          flags: layerReader.u32(offset + 4),
          alphaOffset: layerReader.u32(offset + 8),
          effectId: layerReader.u32(offset + 12),
        });
      }
    }
    const firstLayer = layers[0];
    const texture = firstLayer ? textures[firstLayer.textureId] ?? null : null;
    mapChunks.push({
      indexX,
      indexY,
      areaId,
      holes,
      flags,
      baseX,
      baseY,
      baseZ,
      heights,
      texture,
      layers,
      alpha: mcal?.data ?? new Uint8Array(),
    });
  }
  const mh2o = chunkByMagic(chunks, 'MH2O');
  return {
    textures,
    models: modelNames,
    wmos: wmoNames,
    doodads,
    wmoPlacements,
    chunks: mapChunks,
    liquids: mh2o ? parseMh2o(mh2o.data) : [],
  };
};

export type WdtInfo = {
  tiles: boolean[][];
};

/** 64x64 existence grid. Index is `[tileY][tileX]`, matching `Map_x_y.adt`. */
export const parseWdt = (data: Uint8Array): WdtInfo => {
  const tiles: boolean[][] = [];
  for (let y = 0; y < 64; y += 1) {
    const row: boolean[] = [];
    for (let x = 0; x < 64; x += 1) {
      row.push(false);
    }
    tiles.push(row);
  }
  const main = chunkByMagic(readChunks(data), 'MAIN');
  if (!main) {
    return { tiles };
  }
  const reader = new Reader(main.data);
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const flags = reader.u32((y * 64 + x) * 8);
      const row = tiles[y];
      if (row) {
        row[x] = (flags & 1) !== 0;
      }
    }
  }
  return { tiles };
};
