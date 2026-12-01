import type { RoomStateForClient } from "@tabletop-judge/shared";

/**
 * True when this client is a Shared Screen read from across a room: a
 * Table, except a venue's staff screen. The staff screen is a Table too (no
 * seat, no hand) but it is on the device staff are holding, so it gets the
 * handheld sizes: none of the Table's enlarged type, its "Shared Screen
 * size" zoom, or its fit-to-the-screen shrink.
 */
export function isBigScreen(state: RoomStateForClient): boolean {
  return state.you.role === "table" && !state.you.isVenueController;
}
