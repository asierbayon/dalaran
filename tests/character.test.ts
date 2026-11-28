import { describe, expect, it } from 'vitest';
import { CHARACTER_DBCS, extractCharacter, HUMAN_MALE_MODEL } from '../src/extract/character';
import { characterFilesPresent } from '../src/game/playerCharacter';
import { parseM2 } from '../src/parsers/m2';

describe('character stand-in', () => {
  it('copies client character files and skips what the archive does not have', () => {
    const files = new Map<string, Uint8Array>();
    files.set('DBFilesClient\\ChrRaces.dbc', new TextEncoder().encode('dbc'));
    files.set(HUMAN_MALE_MODEL, tinyModel());
    const written = new Map<string, Uint8Array>();
    const warnings = extractCharacter(
      (path) => files.get(path) ?? null,
      (relative, data) => {
        written.set(relative, data);
      },
    );
    expect(written.get('character/DBFilesClient/ChrRaces.dbc')).toBeTruthy();
    expect(written.has('character/Character/Human/Male/HumanMale.m2')).toBe(true);
    expect(warnings.some((warning) => warning.includes('CreatureDisplayInfo'))).toBe(true);
    expect(CHARACTER_DBCS).toContain('ChrRaces');
  });

  it('keeps the capsule when the character extract is missing', async () => {
    const present = await characterFilesPresent(async () => new Response(null, { status: 404 }));
    expect(present).toBe(false);
  });
});

const tinyModel = (): Uint8Array => {
  const model = new Uint8Array(0x100);
  const view = new DataView(model.buffer);
  model.set(new TextEncoder().encode('MD20'), 0);
  view.setUint32(4, 264, true);
  const parsed = parseM2(model, null);
  expect(parsed.batches).toEqual([]);
  return model;
};
