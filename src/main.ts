import './style.css';
import { BoxGeometry, Mesh, MeshLambertMaterial } from 'three';
import { createAvatar } from './game/avatar';
import { CollisionWorld, PLAYER_BODY, stepBody, type BodyState } from './game/collision';
import { attachControls, createLookState, wishWorldInto } from './game/controls';
import { COURTYARD_SPAWN, courtyardSolids, courtyardTriangles } from './game/courtyard';
import type { DoodadAnimator } from './game/animateDoodads';
import { loadManifestWorld } from './game/loadWorld';
import { loadPlayerCharacter, mountPlayerCharacter } from './game/playerCharacter';
import { AnimationId, type M2Instance } from '@roboto_/wotlk-viewer-core';
import { createView, resizeView } from './game/scene';
import type { Manifest } from './manifest';

const canvas = document.querySelector<HTMLCanvasElement>('#view');
const banner = document.querySelector<HTMLElement>('#banner');
const hud = document.querySelector<HTMLElement>('#hud');
const lookButton = document.querySelector<HTMLButtonElement>('#look-button');

if (!canvas || !banner || !hud || !lookButton) {
  throw new Error('Missing page structure');
}

const view = createView(canvas);
const world = new CollisionWorld();
const avatar = createAvatar();
view.scene.add(avatar);

const look = createLookState();
attachControls(canvas, look, lookButton);

const body: BodyState = { x: 0, y: 0, z: 2, vz: 0 };
const animators: DoodadAnimator[] = [];
let player: M2Instance | null = null;
let playerAnim: 'stand' | 'walk' | 'run' = 'stand';
let running = true;

const setBanner = (title: string, lines: string[]): void => {
  banner.replaceChildren();
  const heading = document.createElement('h1');
  heading.className = 'text-lg font-semibold text-amber-200';
  heading.textContent = title;
  banner.append(heading);
  for (const line of lines) {
    const paragraph = document.createElement('p');
    paragraph.className = 'mt-2 text-sm leading-relaxed text-slate-200';
    paragraph.textContent = line;
    banner.append(paragraph);
  }
};

const setHud = (text: string): void => {
  hud.textContent = text;
};

const addCourtyard = (): void => {
  for (const solid of courtyardSolids()) {
    const sizeX = solid.max[0] - solid.min[0];
    const sizeY = solid.max[1] - solid.min[1];
    const sizeZ = solid.max[2] - solid.min[2];
    const mesh = new Mesh(
      new BoxGeometry(sizeX, sizeY, sizeZ),
      new MeshLambertMaterial({
        color: ((solid.color[0] * 255) << 16) | ((solid.color[1] * 255) << 8) | (solid.color[2] * 255),
      }),
    );
    mesh.position.set(
      (solid.min[0] + solid.max[0]) / 2,
      (solid.min[1] + solid.max[1]) / 2,
      (solid.min[2] + solid.max[2]) / 2,
    );
    view.scene.add(mesh);
  }
  for (const triangle of courtyardTriangles()) {
    world.addTriangle(
      triangle.ax, triangle.ay, triangle.az,
      triangle.bx, triangle.by, triangle.bz,
      triangle.cx, triangle.cy, triangle.cz,
      triangle.walkable,
    );
  }
  body.x = COURTYARD_SPAWN.x;
  body.y = COURTYARD_SPAWN.y;
  body.z = COURTYARD_SPAWN.z;
  look.yaw = COURTYARD_SPAWN.yaw;
};

const placeCamera = (): void => {
  const lookX = body.x + Math.cos(look.yaw) * 0.4;
  const lookY = body.y + Math.sin(look.yaw) * 0.4;
  const lookZ = body.z + 1.45;
  view.camera.up.set(0, 0, 1);
  if (look.firstPerson) {
    avatar.visible = false;
    view.camera.position.set(body.x, body.y, body.z + 1.55);
    const cosPitch = Math.cos(look.pitch);
    view.camera.lookAt(
      body.x + Math.cos(look.yaw) * cosPitch,
      body.y + Math.sin(look.yaw) * cosPitch,
      body.z + 1.55 + Math.sin(look.pitch),
    );
    return;
  }
  avatar.visible = true;
  const cosPitch = Math.cos(look.pitch);
  view.camera.position.set(
    body.x - Math.cos(look.yaw) * cosPitch * look.distance,
    body.y - Math.sin(look.yaw) * cosPitch * look.distance,
    body.z + 1.5 + Math.sin(look.pitch) * look.distance,
  );
  view.camera.lookAt(lookX, lookY, lookZ);
};

const playerAnimation = (mode: 'stand' | 'walk' | 'run'): number => {
  if (mode === 'run') {
    return AnimationId.Run;
  }
  if (mode === 'walk') {
    return AnimationId.Walk;
  }
  return AnimationId.Stand;
};

const startLoop = (): void => {
  let last = performance.now();
  const wish = { x: 0, y: 0 };
  let hudX = Number.NaN;
  let hudY = Number.NaN;
  let hudZ = Number.NaN;
  const frame = (now: number): void => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (running) {
      const speed = look.sprint ? 12 : 7;
      wishWorldInto(look, speed, wish);
      stepBody(world, body, wish.x, wish.y, dt, PLAYER_BODY);
      for (const animator of animators) {
        animator.advance(dt);
      }
      if (player) {
        const moving = Math.hypot(wish.x, wish.y) > 0.01;
        let next: 'stand' | 'walk' | 'run' = 'stand';
        if (moving && look.sprint) {
          next = 'run';
        } else if (moving) {
          next = 'walk';
        }
        if (next !== playerAnim) {
          playerAnim = next;
          void player.playAnimation(playerAnimation(next)).catch(() => undefined);
        }
        player.update(dt * 1000, view.camera);
      }
    }
    avatar.position.set(body.x, body.y, body.z);
    avatar.rotation.z = look.yaw;
    placeCamera();
    const shownX = Math.round(body.x * 10);
    const shownY = Math.round(body.y * 10);
    const shownZ = Math.round(body.z * 10);
    if (shownX !== hudX || shownY !== hudY || shownZ !== hudZ) {
      hudX = shownX;
      hudY = shownY;
      hudZ = shownZ;
      setHud(
        `x ${(shownX / 10).toFixed(1)}   y ${(shownY / 10).toFixed(1)}   z ${(shownZ / 10).toFixed(1)}    WASD move · mouse look · Shift run · F camera`,
      );
    }
    view.renderer.render(view.scene, view.camera);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};

const boot = async (): Promise<void> => {
  window.addEventListener('resize', () => resizeView(view, canvas));
  resizeView(view, canvas);
  const character = await loadPlayerCharacter();
  if (character) {
    mountPlayerCharacter(avatar, character);
    player = character;
  }
  startLoop();
  let manifest: Manifest | null = null;
  try {
    const response = await fetch('/data/manifest.json');
    if (response.ok) {
      manifest = (await response.json()) as Manifest;
    }
  } catch {
    manifest = null;
  }
  if (!manifest || manifest.version !== 1) {
    running = false;
    addCourtyard();
    running = true;
    setBanner('Dalaran data was not found', [
      'This is a procedural courtyard so the walk controls and collision can still be tried.',
      'Point the extractor at your own Wrath of the Lich King 3.3.5a client, then refresh:',
      'WOW_CLIENT_PATH="/path/to/wow" npm run extract',
    ]);
    return;
  }
  running = false;
  setBanner('Loading Dalaran', ['Reading terrain, buildings and doodads…']);
  try {
    const loaded = await loadManifestWorld(manifest, view.scene, world, (progress) => {
      setBanner('Loading Dalaran', [`${progress.label}`, `${progress.loaded} / ${progress.total}`]);
    });
    animators.push(...loaded);
    body.x = manifest.spawn.x;
    body.y = manifest.spawn.y;
    body.z = manifest.spawn.z + 0.1;
    look.yaw = manifest.spawn.yaw;
    running = true;
    setBanner('Dalaran', [
      'Wrath of the Lich King 3.3.5a, Northrend. Click the button, then walk with WASD.',
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load Dalaran';
    addCourtyard();
    running = true;
    setBanner('Could not load Dalaran', [message, 'Showing the procedural courtyard instead.']);
  }
};

void boot();
