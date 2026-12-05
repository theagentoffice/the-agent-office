import { readFileSync } from 'node:fs';
import { validateOfficeManifest, type OfficeManifest } from '@shared';

/** For tests only: the designer's example office (a pirate ship), with fields replaced. */
const EXAMPLE = new URL('../../../server/src/skills/builtin/office-designer/example.json', import.meta.url);

export function exampleManifest(): OfficeManifest {
  const checked = validateOfficeManifest(JSON.parse(readFileSync(EXAMPLE, 'utf8')));
  if (!checked.ok) throw new Error(`the example office is not valid: ${checked.errors.join('; ')}`);
  return checked.value;
}

export function manifestWith(over: Partial<OfficeManifest>): OfficeManifest {
  return { ...exampleManifest(), ...over };
}
