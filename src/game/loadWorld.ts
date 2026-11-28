import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  RepeatWrapping,
  ShaderMaterial,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  type Material,
  type Scene,
  type Wrapping,
} from 'three';
import type { Manifest, MaterialDef, MeshRef } from '../manifest';
import { decodeMesh } from '../meshFormat';
import { attachClip, clipFromBytes, shareGeometrySlice, type DoodadAnimator } from './animateDoodads';
import { CollisionWorld, loadCollisionFile } from './collision';

export type LoadProgress = {
  loaded: number;
  total: number;
  label: string;
};

const textureLoader = new TextureLoader();
const textureCache = new Map<string, Promise<Texture | null>>();

/** WoW textures are top-left origin. flipY stays false so file V is not mirrored. */
export const textureSampling = (
  def: MaterialDef,
): { flipY: false; wrapS: Wrapping; wrapT: Wrapping } => {
  return {
    flipY: false,
    wrapS: def.clampS ? ClampToEdgeWrapping : RepeatWrapping,
    wrapT: def.clampT ? ClampToEdgeWrapping : RepeatWrapping,
  };
};

const loadTexture = (url: string | null): Promise<Texture | null> => {
  if (!url) {
    return Promise.resolve(null);
  }
  const cached = textureCache.get(url);
  if (cached) {
    return cached;
  }
  const pending = textureLoader
    .loadAsync(url)
    .then((texture) => {
      texture.colorSpace = SRGBColorSpace;
      texture.flipY = false;
      return texture;
    })
    .catch(() => null);
  textureCache.set(url, pending);
  return pending;
};

const colorValue = (color: [number, number, number]): number => {
  const red = Math.round(color[0] * 255);
  const green = Math.round(color[1] * 255);
  const blue = Math.round(color[2] * 255);
  return (red << 16) | (green << 8) | blue;
};

const applySampling = (texture: Texture, def: MaterialDef): Texture => {
  const sampled = texture.clone();
  const sampling = textureSampling(def);
  sampled.flipY = sampling.flipY;
  sampled.wrapS = sampling.wrapS;
  sampled.wrapT = sampling.wrapT;
  return sampled;
};

const TWO_LAYER_VERTEX = `
attribute vec2 uv2;
attribute vec4 color;
varying vec2 vUv;
varying vec2 vUv2;
varying vec4 vColor;
void main() {
  vUv = uv;
  vUv2 = uv2;
  vColor = color;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const TWO_LAYER_FRAGMENT = `
uniform sampler2D map;
uniform sampler2D map2;
uniform vec3 tint;
varying vec2 vUv;
varying vec2 vUv2;
varying vec4 vColor;
void main() {
  vec4 baseColor = texture2D(map, vUv);
  vec4 layerColor = texture2D(map2, vUv2);
  vec3 rgb = mix(baseColor.rgb, layerColor.rgb, vColor.a) * vColor.rgb * tint;
  gl_FragColor = vec4(rgb, baseColor.a);
}
`;

const createMaterial = async (def: MaterialDef, base: string): Promise<Material> => {
  const loaded = await loadTexture(def.texture ? `${base}${def.texture}` : null);
  const loadedSecond = await loadTexture(def.texture2 ? `${base}${def.texture2}` : null);
  let map: Texture | null = null;
  if (loaded) {
    map = applySampling(loaded, def);
  }
  if (def.texture2 && map && loadedSecond) {
    const map2 = applySampling(loadedSecond, def);
    return new ShaderMaterial({
      uniforms: {
        map: { value: map },
        map2: { value: map2 },
        tint: { value: new Color(def.color[0], def.color[1], def.color[2]) },
      },
      vertexShader: TWO_LAYER_VERTEX,
      fragmentShader: TWO_LAYER_FRAGMENT,
      side: DoubleSide,
      transparent: def.blend === 'blend' || def.blend === 'add',
      depthWrite: def.blend === 'opaque' || def.blend === 'cutout',
    });
  }
  const options = {
    map,
    color: colorValue(def.color),
    vertexColors: true,
    side: DoubleSide,
    transparent: def.blend === 'blend' || def.blend === 'add',
    alphaTest: def.blend === 'cutout' ? 0.4 : 0,
    depthWrite: def.blend === 'opaque' || def.blend === 'cutout',
  };
  if (def.unlit) {
    return new MeshBasicMaterial(options);
  }
  return new MeshLambertMaterial(options);
};

const geometryFromMesh = (bytes: ArrayBuffer): { geometry: BufferGeometry; materialsNeeded: number } => {
  const decoded = decodeMesh(new Uint8Array(bytes));
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(decoded.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(decoded.normals, 3));
  geometry.setAttribute('uv', new BufferAttribute(decoded.uvs, 2));
  if (decoded.uvs2) {
    geometry.setAttribute('uv2', new BufferAttribute(decoded.uvs2, 2));
  }
  geometry.setAttribute('color', new BufferAttribute(decoded.colors, 4, true));
  geometry.setIndex(new BufferAttribute(decoded.indices, 1));
  for (const batch of decoded.batches) {
    geometry.addGroup(batch.indexStart, batch.indexCount, batch.material);
  }
  geometry.computeBoundingSphere();
  return { geometry, materialsNeeded: decoded.batches.length };
};

export const loadManifestWorld = async (
  manifest: Manifest,
  scene: Scene,
  world: CollisionWorld,
  onProgress: (progress: LoadProgress) => void,
): Promise<DoodadAnimator[]> => {
  const base = '/data/';
  const jobs: Array<{ url: string; kind: 'collision' | 'height' | 'mesh'; mesh?: MeshRef; parent: Group }> = [];
  const root = new Group();
  scene.add(root);
  for (const tile of manifest.tiles) {
    jobs.push({ url: tile.heightfield, kind: 'height', parent: root });
    jobs.push({ url: tile.mesh.url, kind: 'mesh', mesh: tile.mesh, parent: root });
    if (tile.liquid) {
      jobs.push({ url: tile.liquid.url, kind: 'mesh', mesh: tile.liquid, parent: root });
    }
  }
  for (const wmo of manifest.wmos) {
    for (const group of wmo.groups) {
      jobs.push({ url: group.collision, kind: 'collision', parent: root });
      jobs.push({ url: group.mesh.url, kind: 'mesh', mesh: group.mesh, parent: root });
    }
  }
  const modelRefs = manifest.models;
  let loaded = 0;
  const total = jobs.length + Object.keys(modelRefs).length + manifest.wmos.reduce((sum, wmo) => sum + (wmo.doodads.length > 0 ? 1 : 0), 0);
  const step = (label: string): void => {
    loaded += 1;
    onProgress({ loaded, total, label });
  };
  for (const job of jobs) {
    const response = await fetch(`${base}${job.url}`);
    if (!response.ok) {
      step(job.url);
      continue;
    }
    const bytes = await response.arrayBuffer();
    if (job.kind === 'collision') {
      loadCollisionFile(world, new Uint8Array(bytes));
    } else if (job.kind === 'height') {
      world.addHeightfieldFile(new Uint8Array(bytes));
    } else if (job.mesh) {
      const built = geometryFromMesh(bytes);
      const materials: Material[] = [];
      for (const def of job.mesh.materials) {
        materials.push(await createMaterial(def, base));
      }
      if (materials.length === 0) {
        materials.push(new MeshLambertMaterial({ color: 0x888888, side: DoubleSide }));
      }
      const mesh = new Mesh(built.geometry, materials.length === 1 ? materials[0] : materials);
      job.parent.add(mesh);
    }
    step(job.url);
  }
  const animators: DoodadAnimator[] = [];
  const modelGeometry = new Map<string, { geometry: BufferGeometry; materials: Material[] }>();
  for (const [key, ref] of Object.entries(modelRefs)) {
    const response = await fetch(`${base}${ref.url}`);
    if (!response.ok) {
      step(key);
      continue;
    }
    const built = geometryFromMesh(await response.arrayBuffer());
    const materials: Material[] = [];
    for (const def of ref.materials) {
      materials.push(await createMaterial(def, base));
    }
    modelGeometry.set(key, { geometry: built.geometry, materials });
    if (ref.animation) {
      const animResponse = await fetch(`${base}${ref.animation}`);
      if (animResponse.ok) {
        animators.push(attachClip(clipFromBytes(new Uint8Array(await animResponse.arrayBuffer())), built.geometry));
      }
    }
    step(key);
  }
  for (const wmo of manifest.wmos) {
    const byModel = new Map<string, number[]>();
    wmo.doodads.forEach((doodad, index) => {
      const list = byModel.get(doodad.model);
      if (list) {
        list.push(index);
      } else {
        byModel.set(doodad.model, [index]);
      }
    });
    for (const [modelKey, indices] of byModel) {
      const model = modelGeometry.get(modelKey);
      if (!model) {
        continue;
      }
      const matrix = new Matrix4();
      model.materials.forEach((material, materialIndex) => {
        const group = model.geometry.groups.find((item) => item.materialIndex === materialIndex);
        let geometry = model.geometry;
        if (model.geometry.groups.length > 1) {
          if (!group) {
            return;
          }
          geometry = shareGeometrySlice(model.geometry, group.start, group.count);
        } else if (materialIndex !== 0) {
          return;
        } else {
          geometry = model.geometry.clone();
        }
        const instanced = new InstancedMesh(geometry, material, indices.length);
        indices.forEach((doodadIndex, instanceIndex) => {
          const doodad = wmo.doodads[doodadIndex];
          if (!doodad) {
            return;
          }
          matrix.fromArray(doodad.matrix);
          instanced.setMatrixAt(instanceIndex, matrix);
        });
        instanced.instanceMatrix.needsUpdate = true;
        instanced.frustumCulled = false;
        root.add(instanced);
      });
    }
    step(wmo.name);
  }
  return animators;
};
