export type LookState = {
  yaw: number;
  pitch: number;
  forward: number;
  right: number;
  sprint: boolean;
  firstPerson: boolean;
  distance: number;
};

export const createLookState = (yaw = 0): LookState => {
  return {
    yaw,
    pitch: -0.25,
    forward: 0,
    right: 0,
    sprint: false,
    firstPerson: false,
    distance: 7,
  };
};

export const attachControls = (canvas: HTMLCanvasElement, look: LookState, lookButton: HTMLButtonElement): (() => void) => {
  const keys = new Set<string>();

  const syncWish = (): void => {
    let forward = 0;
    let right = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) {
      forward += 1;
    }
    if (keys.has('KeyS') || keys.has('ArrowDown')) {
      forward -= 1;
    }
    if (keys.has('KeyD') || keys.has('ArrowRight')) {
      right += 1;
    }
    if (keys.has('KeyA') || keys.has('ArrowLeft')) {
      right -= 1;
    }
    look.forward = forward;
    look.right = right;
    look.sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    keys.add(event.code);
    if (event.code === 'KeyF') {
      look.firstPerson = !look.firstPerson;
    }
    syncWish();
  };

  const handleKeyUp = (event: KeyboardEvent): void => {
    keys.delete(event.code);
    syncWish();
  };

  const handleMouseMove = (event: MouseEvent): void => {
    if (document.pointerLockElement !== canvas) {
      return;
    }
    look.yaw -= event.movementX * 0.0022;
    look.pitch -= event.movementY * 0.002;
    if (look.pitch > 1.15) {
      look.pitch = 1.15;
    }
    if (look.pitch < -1.2) {
      look.pitch = -1.2;
    }
  };

  const handleWheel = (event: WheelEvent): void => {
    look.distance += event.deltaY * 0.005;
    if (look.distance < 2) {
      look.distance = 2;
    }
    if (look.distance > 22) {
      look.distance = 22;
    }
  };

  const requestLook = (): void => {
    canvas.requestPointerLock();
  };

  const handleLookClick = (): void => {
    requestLook();
  };

  const handleLookKey = (event: KeyboardEvent): void => {
    if (event.code === 'Enter' || event.code === 'Space') {
      requestLook();
    }
  };

  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('keyup', handleKeyUp);
  window.addEventListener('mousemove', handleMouseMove);
  canvas.addEventListener('wheel', handleWheel, { passive: true });
  lookButton.addEventListener('click', handleLookClick);
  lookButton.addEventListener('keydown', handleLookKey);

  return () => {
    window.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('keyup', handleKeyUp);
    window.removeEventListener('mousemove', handleMouseMove);
    canvas.removeEventListener('wheel', handleWheel);
    lookButton.removeEventListener('click', handleLookClick);
    lookButton.removeEventListener('keydown', handleLookKey);
  };
};

export const wishWorldInto = (
  look: LookState,
  speed: number,
  out: { x: number; y: number },
): { x: number; y: number } => {
  const length = Math.hypot(look.forward, look.right);
  if (length === 0) {
    out.x = 0;
    out.y = 0;
    return out;
  }
  const forward = look.forward / length;
  const right = look.right / length;
  const sin = Math.sin(look.yaw);
  const cos = Math.cos(look.yaw);
  out.x = (cos * forward + sin * right) * speed;
  out.y = (sin * forward - cos * right) * speed;
  return out;
};

export const wishWorld = (look: LookState, speed: number): { x: number; y: number } => {
  return wishWorldInto(look, speed, { x: 0, y: 0 });
};
