/**
 * A game's saved status can lag behind, so its start time counts too.
 * Otherwise a pick could be made after the game began and still be settled as a win.
 */
export function hasGameStarted(game: { status?: string; startTime: Date | string }, now: Date = new Date()): boolean {
  return (game.status ?? 'scheduled') !== 'scheduled' || new Date(game.startTime) <= now;
}
