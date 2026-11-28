import { Group, Vector3, Vector4 } from 'three';
import {
  AnimationId,
  AssetManager,
  CharacterBuilder,
  GameData,
  Gender,
  HttpDataSource,
  M2_MAX_LIGHTS,
  M2_MAX_POINT_LIGHTS,
  type M2Instance,
  type M2Lighting,
} from '@roboto_/wotlk-viewer-core';
import { characterProbePath } from '../extract/character';

export const characterDataUrl = `/data/character/${characterProbePath}`;

/** True when a client extract has put ChrRaces.dbc where the character library looks. */
export const characterFilesPresent = async (
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> => {
  try {
    const response = await fetchImpl(characterDataUrl);
    return response.ok;
  } catch {
    return false;
  }
};

const lighting = (): M2Lighting => {
  return {
    ambient: new Vector3(0.55, 0.55, 0.58),
    lights: Array.from({ length: M2_MAX_LIGHTS }, (_, index) => ({
      direction: new Vector3(0.4, 0.2, 0.8).normalize(),
      color: index === 0 ? new Vector3(1, 0.95, 0.85) : new Vector3(),
    })),
    points: Array.from({ length: M2_MAX_POINT_LIGHTS }, () => ({
      color: new Vector3(),
      position: new Vector3(),
    })),
    fog: new Vector4(0, 0, 0, 0),
  };
};

/**
 * A human stand-in from the user's own client files. Returns null when those
 * files are absent or the library cannot assemble them, so the capsule stays.
 */
export const loadPlayerCharacter = async (): Promise<M2Instance | null> => {
  if (!(await characterFilesPresent())) {
    return null;
  }
  try {
    const assets = new AssetManager(new HttpDataSource('/data/character'));
    const character = await new CharacterBuilder(assets, new GameData(assets), lighting()).build({
      race: 1,
      gender: Gender.Male,
    });
    await character.playAnimation(AnimationId.Stand);
    return character;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'character failed';
    console.warn(`Character model unavailable (${message}). Keeping the capsule.`);
    return null;
  }
};

export const mountPlayerCharacter = (avatar: Group, character: M2Instance): void => {
  for (const child of avatar.children) {
    child.visible = false;
  }
  avatar.add(character);
};
