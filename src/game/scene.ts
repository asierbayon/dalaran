import {
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from 'three';

export type View = {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
};

export const createView = (canvas: HTMLCanvasElement): View => {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  const scene = new Scene();
  scene.background = new Color(0x8eafc9);
  scene.fog = new Fog(0x8eafc9, 40, 280);
  const camera = new PerspectiveCamera(60, canvas.clientWidth / Math.max(1, canvas.clientHeight), 0.1, 2000);
  camera.up.set(0, 0, 1);
  const sky = new HemisphereLight(0xd5e6ff, 0x3a2a55, 0.95);
  scene.add(sky);
  const sun = new DirectionalLight(0xfff0d0, 1.15);
  sun.position.set(-40, -25, 80);
  scene.add(sun);
  const fill = new DirectionalLight(0x8899cc, 0.35);
  fill.position.set(30, 40, 20);
  scene.add(fill);
  return { renderer, scene, camera };
};

export const resizeView = (view: View, canvas: HTMLCanvasElement): void => {
  const width = canvas.clientWidth;
  const height = Math.max(1, canvas.clientHeight);
  view.renderer.setSize(width, height, false);
  view.camera.aspect = width / height;
  view.camera.updateProjectionMatrix();
};
