import { Reader } from './binary';
import { quatToMat4, type Mat4 } from './math';

/**
 * WotLK M2 bone size is 88 bytes: three 20-byte tracks (per-sequence arrays,
 * no interpolation ranges) and a compressed quaternion. Sequences are 64 bytes.
 * Tracks whose bytes live in a separate .anim file are left empty.
 */

const BONE_SIZE = 88;
const SEQUENCE_SIZE = 64;
const TRACK_SIZE = 20;

type Vec3Keys = { times: number[]; values: number[] };
type QuatKeys = { times: number[]; values: number[] };

export type BoneClip = {
  parent: number;
  pivot: [number, number, number];
  translation: { interpolation: number; keys: Vec3Keys };
  rotation: { interpolation: number; keys: QuatKeys };
  scale: { interpolation: number; keys: Vec3Keys };
};

export type DoodadClip = {
  duration: number;
  bones: BoneClip[];
  weights: Uint8Array;
  indices: Uint8Array;
};

const emptyVec = (): Vec3Keys => ({ times: [], values: [] });
const emptyQuat = (): QuatKeys => ({ times: [], values: [] });

const readArray = (reader: Reader, offset: number): { count: number; offset: number } => {
  if (offset + 8 > reader.length) {
    return { count: 0, offset: 0 };
  }
  return { count: reader.u32(offset), offset: reader.u32(offset + 4) };
};

const inFile = (reader: Reader, offset: number, bytes: number): boolean => {
  return offset > 0 && offset + bytes <= reader.length;
};

const readVecTrack = (
  reader: Reader,
  trackOffset: number,
  sequenceIndex: number,
): { interpolation: number; globalSequence: number; keys: Vec3Keys } => {
  return readTrack(reader, trackOffset, sequenceIndex, 12, (offset) => [
    reader.f32(offset),
    reader.f32(offset + 4),
    reader.f32(offset + 8),
  ]);
};

const readQuatTrack = (
  reader: Reader,
  trackOffset: number,
  sequenceIndex: number,
): { interpolation: number; globalSequence: number; keys: QuatKeys } => {
  return readTrack(reader, trackOffset, sequenceIndex, 8, (offset) => [
    reader.i16(offset) / 32767,
    reader.i16(offset + 2) / 32767,
    reader.i16(offset + 4) / 32767,
    reader.i16(offset + 6) / 32767,
  ]);
};

const readTrack = (
  reader: Reader,
  trackOffset: number,
  sequenceIndex: number,
  valueBytes: number,
  readValue: (offset: number) => number[],
): { interpolation: number; globalSequence: number; keys: { times: number[]; values: number[] } } => {
  const interpolation = reader.u16(trackOffset);
  const globalSequence = reader.u16(trackOffset + 2);
  const timesOuter = readArray(reader, trackOffset + 4);
  const valuesOuter = readArray(reader, trackOffset + 12);
  const index = globalSequence !== 0xffff ? 0 : sequenceIndex;
  const keys = { times: [] as number[], values: [] as number[] };
  if (index >= timesOuter.count || index >= valuesOuter.count) {
    return { interpolation, globalSequence, keys };
  }
  const timesInner = readArray(reader, timesOuter.offset + index * 8);
  const valuesInner = readArray(reader, valuesOuter.offset + index * 8);
  if (!inFile(reader, timesInner.offset, timesInner.count * 4)) {
    return { interpolation, globalSequence, keys };
  }
  const stride = interpolation >= 2 ? valueBytes * 3 : valueBytes;
  if (!inFile(reader, valuesInner.offset, valuesInner.count * stride)) {
    return { interpolation, globalSequence, keys };
  }
  for (let i = 0; i < timesInner.count; i += 1) {
    keys.times.push(reader.u32(timesInner.offset + i * 4));
  }
  const count = Math.min(timesInner.count, valuesInner.count);
  for (let i = 0; i < count; i += 1) {
    keys.values.push(...readValue(valuesInner.offset + i * stride));
  }
  return { interpolation, globalSequence, keys };
};

type SequenceInfo = { id: number; duration: number; flags: number; aliasNext: number };

const readSequences = (reader: Reader): SequenceInfo[] => {
  const array = readArray(reader, 0x1c);
  const sequences: SequenceInfo[] = [];
  if (!inFile(reader, array.offset, array.count * SEQUENCE_SIZE)) {
    return sequences;
  }
  for (let i = 0; i < array.count; i += 1) {
    const offset = array.offset + i * SEQUENCE_SIZE;
    sequences.push({
      id: reader.u16(offset),
      duration: reader.u32(offset + 4),
      flags: reader.u32(offset + 0x0c),
      aliasNext: reader.u16(offset + 0x22),
    });
  }
  return sequences;
};

const resolveSequence = (sequences: SequenceInfo[], start: number): number => {
  let index = start;
  const seen = new Set<number>();
  while (index >= 0 && index < sequences.length && !seen.has(index)) {
    seen.add(index);
    const sequence = sequences[index];
    if (!sequence || (sequence.flags & 0x40) === 0) {
      return index;
    }
    index = sequence.aliasNext;
  }
  return start;
};

const sequenceIndexFor = (sequences: SequenceInfo[]): number => {
  const stand = sequences.findIndex((sequence) => sequence.id === 0);
  if (stand >= 0) {
    return resolveSequence(sequences, stand);
  }
  return sequences.length > 0 ? resolveSequence(sequences, 0) : 0;
};

const globalDuration = (reader: Reader, index: number): number => {
  const loops = readArray(reader, 0x14);
  if (index >= loops.count || !inFile(reader, loops.offset, (index + 1) * 4)) {
    return 0;
  }
  return reader.u32(loops.offset + index * 4);
};

const keysMove = (keys: { times: number[]; values: number[] }, width: number): boolean => {
  if (keys.times.length < 2 || keys.values.length < width * 2) {
    return false;
  }
  for (let i = width; i < keys.values.length; i += 1) {
    if (keys.values[i] !== keys.values[i % width]) {
      return true;
    }
  }
  return false;
};

/** Stand (or the first sequence), with in-file tracks. Null when nothing moves. */
export const clipFromM2 = (modelBytes: Uint8Array): Omit<DoodadClip, 'weights' | 'indices'> | null => {
  const reader = new Reader(modelBytes);
  if (modelBytes.length < 0x40) {
    return null;
  }
  const magic = String.fromCharCode(modelBytes[0] ?? 0, modelBytes[1] ?? 0, modelBytes[2] ?? 0, modelBytes[3] ?? 0);
  if (magic !== 'MD20') {
    return null;
  }
  const sequences = readSequences(reader);
  const sequenceIndex = sequenceIndexFor(sequences);
  const sequence = sequences[sequenceIndex];
  const bonesArray = readArray(reader, 0x2c);
  if (bonesArray.count === 0 || !inFile(reader, bonesArray.offset, bonesArray.count * BONE_SIZE)) {
    return null;
  }
  let duration = sequence?.duration ?? 0;
  const bones: BoneClip[] = [];
  let moves = false;
  for (let i = 0; i < bonesArray.count; i += 1) {
    const offset = bonesArray.offset + i * BONE_SIZE;
    const parent = reader.i16(offset + 8);
    const translation = readVecTrack(reader, offset + 16, sequenceIndex);
    const rotation = readQuatTrack(reader, offset + 16 + TRACK_SIZE, sequenceIndex);
    const scale = readVecTrack(reader, offset + 16 + TRACK_SIZE * 2, sequenceIndex);
    if (translation.globalSequence !== 0xffff && translation.keys.times.length > 0) {
      duration = Math.max(duration, globalDuration(reader, translation.globalSequence));
    }
    if (keysMove(translation.keys, 3) || keysMove(rotation.keys, 4) || keysMove(scale.keys, 3)) {
      moves = true;
    }
    bones.push({
      parent,
      pivot: [reader.f32(offset + 76), reader.f32(offset + 80), reader.f32(offset + 84)],
      translation: { interpolation: translation.interpolation, keys: translation.keys },
      rotation: { interpolation: rotation.interpolation, keys: rotation.keys },
      scale: { interpolation: scale.interpolation, keys: scale.keys },
    });
  }
  if (!moves || duration <= 0) {
    return null;
  }
  return { duration, bones };
};

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

const sampleChannel = (times: number[], values: number[], width: number, time: number, fallback: number[]): number[] => {
  if (times.length === 0 || values.length < width) {
    return fallback;
  }
  if (time <= (times[0] ?? 0) || times.length === 1) {
    return values.slice(0, width);
  }
  const last = times.length - 1;
  if (time >= (times[last] ?? 0)) {
    return values.slice(last * width, last * width + width);
  }
  let hi = 1;
  while (hi < times.length && (times[hi] ?? 0) < time) {
    hi += 1;
  }
  const lo = hi - 1;
  const t0 = times[lo] ?? 0;
  const t1 = times[hi] ?? t0 + 1;
  const span = t1 - t0 || 1;
  const t = (time - t0) / span;
  const out: number[] = [];
  for (let i = 0; i < width; i += 1) {
    out.push(lerp(values[lo * width + i] ?? 0, values[hi * width + i] ?? 0, t));
  }
  return out;
};

const normalizeQuat = (value: number[]): [number, number, number, number] => {
  const x = value[0] ?? 0;
  const y = value[1] ?? 0;
  const z = value[2] ?? 0;
  const w = value[3] ?? 1;
  const length = Math.hypot(x, y, z, w) || 1;
  return [x / length, y / length, z / length, w / length];
};

const scaleMat = (x: number, y: number, z: number): Mat4 => {
  const m = new Float64Array(16);
  m[0] = x;
  m[5] = y;
  m[10] = z;
  m[15] = 1;
  return m;
};

const translation = (x: number, y: number, z: number): Mat4 => {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
};

const multiply = (a: Mat4, b: Mat4): Mat4 => {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        a[row] * b[col * 4] +
        a[4 + row] * b[col * 4 + 1] +
        a[8 + row] * b[col * 4 + 2] +
        a[12 + row] * b[col * 4 + 3];
    }
  }
  return out;
};

const boneLocal = (bone: BoneClip, time: number): Mat4 => {
  const trans = sampleChannel(bone.translation.keys.times, bone.translation.keys.values, 3, time, [0, 0, 0]);
  const rot = normalizeQuat(sampleChannel(bone.rotation.keys.times, bone.rotation.keys.values, 4, time, [0, 0, 0, 1]));
  const scale = sampleChannel(bone.scale.keys.times, bone.scale.keys.values, 3, time, [1, 1, 1]);
  const pivot = bone.pivot;
  const spin = multiply(quatToMat4(rot[0], rot[1], rot[2], rot[3]), scaleMat(scale[0] ?? 1, scale[1] ?? 1, scale[2] ?? 1));
  const around = multiply(translation(pivot[0], pivot[1], pivot[2]), multiply(translation(trans[0] ?? 0, trans[1] ?? 0, trans[2] ?? 0), spin));
  return multiply(around, translation(-pivot[0], -pivot[1], -pivot[2]));
};

/** Column-major 4x4 per bone, parents applied. `out` is reused by the viewer. */
export const samplePose = (clip: Pick<DoodadClip, 'bones'>, time: number, out: Float32Array): void => {
  const locals: Mat4[] = [];
  for (const bone of clip.bones) {
    locals.push(boneLocal(bone, time));
  }
  for (let i = 0; i < clip.bones.length; i += 1) {
    const bone = clip.bones[i];
    const local = locals[i] ?? translation(0, 0, 0);
    const parent = bone && bone.parent >= 0 ? locals[bone.parent] : null;
    const world = parent ? multiply(parent, local) : local;
    locals[i] = world;
    out.set(world, i * 16);
  }
};

export const skinPositions = (
  bind: Float32Array,
  weights: Uint8Array,
  boneIndices: Uint8Array,
  pose: Float32Array,
  out: Float32Array,
): void => {
  const count = bind.length / 3;
  for (let vertex = 0; vertex < count; vertex += 1) {
    const x = bind[vertex * 3] ?? 0;
    const y = bind[vertex * 3 + 1] ?? 0;
    const z = bind[vertex * 3 + 2] ?? 0;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let weightSum = 0;
    for (let influence = 0; influence < 4; influence += 1) {
      const weight = weights[vertex * 4 + influence] ?? 0;
      if (weight === 0) {
        continue;
      }
      const bone = boneIndices[vertex * 4 + influence] ?? 0;
      const m = bone * 16;
      const w = weight / 255;
      sx += (pose[m] * x + pose[m + 4] * y + pose[m + 8] * z + pose[m + 12]) * w;
      sy += (pose[m + 1] * x + pose[m + 5] * y + pose[m + 9] * z + pose[m + 13]) * w;
      sz += (pose[m + 2] * x + pose[m + 6] * y + pose[m + 10] * z + pose[m + 14]) * w;
      weightSum += w;
    }
    if (weightSum === 0) {
      out[vertex * 3] = x;
      out[vertex * 3 + 1] = y;
      out[vertex * 3 + 2] = z;
      continue;
    }
    out[vertex * 3] = sx;
    out[vertex * 3 + 1] = sy;
    out[vertex * 3 + 2] = sz;
  }
};

export const encodeClip = (clip: DoodadClip): Uint8Array => {
  let bytes = 20 + clip.weights.length + clip.indices.length;
  for (const bone of clip.bones) {
    bytes += 24;
    bytes += 8 + bone.translation.keys.times.length * 4 + bone.translation.keys.values.length * 4;
    bytes += 8 + bone.rotation.keys.times.length * 4 + bone.rotation.keys.values.length * 4;
    bytes += 8 + bone.scale.keys.times.length * 4 + bone.scale.keys.values.length * 4;
  }
  const out = new Uint8Array(bytes);
  out.set(new TextEncoder().encode('DANM'), 0);
  const view = new DataView(out.buffer);
  const vertexCount = clip.weights.length / 4;
  view.setUint32(4, 1, true);
  view.setUint32(8, clip.duration, true);
  view.setUint32(12, vertexCount, true);
  view.setUint32(16, clip.bones.length, true);
  let offset = 20;
  out.set(clip.weights, offset);
  offset += clip.weights.length;
  out.set(clip.indices, offset);
  offset += clip.indices.length;
  const writeKeys = (interpolation: number, times: number[], values: number[]): void => {
    view.setUint16(offset, interpolation, true);
    view.setUint16(offset + 2, times.length, true);
    view.setUint16(offset + 4, values.length, true);
    offset += 8;
    for (const time of times) {
      view.setUint32(offset, time, true);
      offset += 4;
    }
    for (const value of values) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
  };
  for (const bone of clip.bones) {
    view.setInt16(offset, bone.parent, true);
    view.setFloat32(offset + 4, bone.pivot[0], true);
    view.setFloat32(offset + 8, bone.pivot[1], true);
    view.setFloat32(offset + 12, bone.pivot[2], true);
    offset += 16;
    writeKeys(bone.translation.interpolation, bone.translation.keys.times, bone.translation.keys.values);
    writeKeys(bone.rotation.interpolation, bone.rotation.keys.times, bone.rotation.keys.values);
    writeKeys(bone.scale.interpolation, bone.scale.keys.times, bone.scale.keys.values);
  }
  return out.subarray(0, offset);
};

export const decodeClip = (data: Uint8Array): DoodadClip => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const magic = String.fromCharCode(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0);
  if (magic !== 'DANM') {
    throw new Error(`Not a doodad animation (magic ${magic})`);
  }
  const duration = view.getUint32(8, true);
  const vertexCount = view.getUint32(12, true);
  const boneCount = view.getUint32(16, true);
  let offset = 20;
  const weights = data.subarray(offset, offset + vertexCount * 4);
  offset += vertexCount * 4;
  const indices = data.subarray(offset, offset + vertexCount * 4);
  offset += vertexCount * 4;
  const readKeys = (): { interpolation: number; times: number[]; values: number[] } => {
    const interpolation = view.getUint16(offset, true);
    const timeCount = view.getUint16(offset + 2, true);
    const valueCount = view.getUint16(offset + 4, true);
    offset += 8;
    const times: number[] = [];
    for (let i = 0; i < timeCount; i += 1) {
      times.push(view.getUint32(offset, true));
      offset += 4;
    }
    const values: number[] = [];
    for (let i = 0; i < valueCount; i += 1) {
      values.push(view.getFloat32(offset, true));
      offset += 4;
    }
    return { interpolation, times, values };
  };
  const bones: BoneClip[] = [];
  for (let i = 0; i < boneCount; i += 1) {
    const parent = view.getInt16(offset, true);
    const pivot: [number, number, number] = [
      view.getFloat32(offset + 4, true),
      view.getFloat32(offset + 8, true),
      view.getFloat32(offset + 12, true),
    ];
    offset += 16;
    const translation = readKeys();
    const rotation = readKeys();
    const scale = readKeys();
    bones.push({
      parent,
      pivot,
      translation: { interpolation: translation.interpolation, keys: { times: translation.times, values: translation.values } },
      rotation: { interpolation: rotation.interpolation, keys: { times: rotation.times, values: rotation.values } },
      scale: { interpolation: scale.interpolation, keys: { times: scale.times, values: scale.values } },
    });
  }
  return { duration, bones, weights, indices };
};
