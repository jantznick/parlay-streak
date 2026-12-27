import type { Bet } from '../../interfaces';

/** The recent numbers behind a daily bet. Other bets have none. */
export function BetHint({ bet }: { bet: Pick<Bet, 'hint' | 'level'> }) {
  if (!bet.hint) return null;
  return (
    <p className="text-sm text-slate-400">
      {bet.level === 'easier' && <span className="font-medium text-emerald-400">Easier. </span>}
      {bet.hint}
    </p>
  );
}
