import { BufferAttribute, BufferGeometry } from 'three';
import { decodeClip, samplePose, skinPositions, type DoodadClip } from '../doodadAnim';

export type DoodadAnimator = {
  advance: (seconds: number) => void;
};

/** One shared pose for every instance of a model. Scratch buffers live for the session. */
export const attachClip = (clip: DoodadClip, geometry: BufferGeometry): DoodadAnimator => {
  const position = geometry.getAttribute('position');
  const bind = new Float32Array(position.array);
  const pose = new Float32Array(Math.max(1, clip.bones.length) * 16);
  let time = 0;
  return {
    advance: (seconds) => {
      if (clip.duration <= 0 || !(position.array instanceof Float32Array)) {
        return;
      }
      time += seconds * 1000;
      if (time >= clip.duration) {
        time %= clip.duration;
      }
      samplePose(clip, time, pose);
      skinPositions(bind, clip.weights, clip.indices, pose, position.array);
      position.needsUpdate = true;
    },
  };
};

export const clipFromBytes = (data: Uint8Array): DoodadClip => decodeClip(data);

export const shareGeometrySlice = (source: BufferGeometry, indexStart: number, indexCount: number): BufferGeometry => {
  const geometry = new BufferGeometry();
  for (const name of Object.keys(source.attributes)) {
    const attribute = source.getAttribute(name);
    if (attribute) {
      geometry.setAttribute(name, attribute);
    }
  }
  const index = source.getIndex();
  if (!index) {
    return geometry;
  }
  const next = index.array.slice(indexStart, indexStart + indexCount);
  geometry.setIndex(new BufferAttribute(Uint32Array.from(next), 1));
  return geometry;
};
