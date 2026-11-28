import { describe, expect, it } from 'vitest';
import { CollisionWorld, PLAYER_BODY, stepBody, type BodyState } from '../src/game/collision';
import { courtyardTriangles } from '../src/game/courtyard';

const worldFromCourtyard = (): CollisionWorld => {
  const world = new CollisionWorld();
  for (const triangle of courtyardTriangles()) {
    world.addTriangle(
      triangle.ax, triangle.ay, triangle.az,
      triangle.bx, triangle.by, triangle.bz,
      triangle.cx, triangle.cy, triangle.cz,
      triangle.walkable,
    );
  }
  return world;
};

const settle = (world: CollisionWorld, state: BodyState): void => {
  for (let i = 0; i < 30; i += 1) {
    stepBody(world, state, 0, 0, 1 / 30, PLAYER_BODY);
  }
};

describe('walking collision', () => {
  it('lands on the courtyard floor', () => {
    const world = worldFromCourtyard();
    const state: BodyState = { x: -6, y: 0, z: 3, vz: 0 };
    settle(world, state);
    expect(state.z).toBeCloseTo(0, 2);
  });

  it('does not walk through the pillar', () => {
    const world = worldFromCourtyard();
    const state: BodyState = { x: -6, y: 0, z: 0.05, vz: 0 };
    for (let i = 0; i < 90; i += 1) {
      stepBody(world, state, 7, 0, 1 / 30, PLAYER_BODY);
    }
    expect(state.x).toBeLessThan(-2);
    expect(state.z).toBeCloseTo(0, 1);
  });

  it('walks up the steps onto the platform', () => {
    const world = worldFromCourtyard();
    const state: BodyState = { x: 2.15, y: 0, z: 0.05, vz: 0 };
    for (let i = 0; i < 36; i += 1) {
      stepBody(world, state, 4, 0, 1 / 30, PLAYER_BODY);
    }
    expect(state.x).toBeGreaterThan(5);
    expect(state.x).toBeLessThan(10);
    expect(state.z).toBeGreaterThan(0.5);
  });

  it('is stopped by a tall perimeter wall', () => {
    const world = worldFromCourtyard();
    const state: BodyState = { x: 0, y: 12, z: 0.05, vz: 0 };
    for (let i = 0; i < 90; i += 1) {
      stepBody(world, state, 0, 6, 1 / 30, PLAYER_BODY);
    }
    expect(state.y).toBeLessThan(15);
    expect(state.y).toBeGreaterThan(12);
  });
});
