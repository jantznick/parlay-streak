import { getBetSideLabels } from '@shared/utils/betSides';
import type { Bet, Game } from '../interfaces';

export { getBetSideLabels };

/** Every result an admin can give a bet */
export function getHandResults(bet: Bet, game: Pick<Game, 'homeTeam' | 'awayTeam' | 'metadata'>) {
  const { side1, side2 } = getBetSideLabels(bet, game);
  return [
    { value: side1.value, label: `${side1.label} won` },
    { value: side2.value, label: `${side2.label} won` },
    { value: 'push', label: 'Push: exactly on the line' },
    { value: 'void', label: 'Void: the pick does not count' },
  ];
}

/** Short form, for a sentence */
export function formatHandResult(bet: Bet, game: Pick<Game, 'homeTeam' | 'awayTeam' | 'metadata'>, result: string): string {
  const label = getHandResults(bet, game).find((option) => option.value === result)?.label ?? result;
  return label.split(':')[0];
}
