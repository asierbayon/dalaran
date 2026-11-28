import { parseM2, skinPathFor } from '../parsers/m2';

/**
 * Files `@roboto_/wotlk-viewer-core` reads for an undressed human.
 * The bytes stay in gitignored `public/data/character/`. Nothing here is vendored.
 */
export const CHARACTER_DBCS = [
  'ChrRaces',
  'CreatureDisplayInfo',
  'CreatureModelData',
  'CharSections',
  'CharHairGeosets',
  'CharacterFacialHairStyles',
  'HelmetGeosetVisData',
];

/** Public 3.3.5a path for the human male body. The client file is not stored in git. */
export const HUMAN_MALE_MODEL = 'Character\\Human\\Male\\HumanMale.m2';

export const characterProbePath = 'DBFilesClient/ChrRaces.dbc';

const dbcArchivePath = (name: string): string => `DBFilesClient\\${name}.dbc`;

const relativeClientPath = (archivePath: string): string => {
  return archivePath.replace(/\\/g, '/').replace(/^\/+/, '');
};

export const extractCharacter = (
  read: (archivePath: string) => Uint8Array | null,
  write: (relative: string, data: Uint8Array) => void,
): string[] => {
  const warnings: string[] = [];
  for (const name of CHARACTER_DBCS) {
    const archivePath = dbcArchivePath(name);
    const data = read(archivePath);
    if (!data) {
      warnings.push(`Missing ${archivePath}`);
      continue;
    }
    write(`character/${relativeClientPath(archivePath)}`, data);
  }
  const model = read(HUMAN_MALE_MODEL);
  if (!model) {
    warnings.push(`Missing ${HUMAN_MALE_MODEL}`);
    return warnings;
  }
  write(`character/${relativeClientPath(HUMAN_MALE_MODEL)}`, model);
  const skinPath = skinPathFor(HUMAN_MALE_MODEL);
  const skin = read(skinPath);
  if (!skin) {
    warnings.push(`Missing ${skinPath}`);
  } else {
    write(`character/${relativeClientPath(skinPath)}`, skin);
  }
  try {
    const parsed = parseM2(model, skin);
    const seen = new Set<string>();
    for (const batch of parsed.batches) {
      if (!batch.texture || seen.has(batch.texture)) {
        continue;
      }
      seen.add(batch.texture);
      const texture = read(batch.texture);
      if (!texture) {
        warnings.push(`Missing ${batch.texture}`);
        continue;
      }
      write(`character/${relativeClientPath(batch.texture)}`, texture);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'character model failed';
    warnings.push(`${HUMAN_MALE_MODEL}: ${message}`);
  }
  return warnings;
};
