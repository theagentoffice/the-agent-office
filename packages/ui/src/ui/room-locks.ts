import { DEFAULT_PERKS } from '@shared';
import type { RoomPick } from '../state/store.js';
import { fetchPerkOverrides } from './auth.js';

/** The perk a room is unlocked by, where its id differs: the office is Retro. */
const ROOM_PERKS: Partial<Record<RoomPick, string>> = { office: 'retro' };

/**
 * The level each built-in room unlocks at, as the admin set it or else by
 * default, for Settings and a space's skins to lock the same rooms.
 */
export async function roomUnlockLevels(): Promise<(room: RoomPick) => number> {
  const overrides = await fetchPerkOverrides();
  return (room) => {
    const perkId = ROOM_PERKS[room] ?? room;
    return overrides.get(perkId) ?? DEFAULT_PERKS.find((p) => p.id === perkId)?.unlockLevel ?? 0;
  };
}
