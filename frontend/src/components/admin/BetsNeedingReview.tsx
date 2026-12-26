import { formatDateWithTime } from '../../utils/formatting';
import type { ReviewBet } from '../../interfaces';

/** Bets that could not be settled automatically, and settled ones whose numbers were corrected afterwards */
export function BetsNeedingReview({ bets }: { bets: ReviewBet[] }) {
  if (bets.length === 0) return null;

  return (
    <div className="bg-yellow-900/20 border border-yellow-800 rounded-lg p-4 mb-6">
      <h2 className="text-yellow-400 font-semibold mb-2">Needs a look ({bets.length})</h2>
      <ul className="space-y-2">
        {bets.map((bet) => (
          <li key={bet.id} className="text-sm">
            <div className="text-white">
              {bet.displayTextOverride || bet.displayText}
              <span className="text-slate-400">
                {' '}• {bet.game.awayTeam} @ {bet.game.homeTeam} • {formatDateWithTime(bet.game.startTime)}
              </span>
            </div>
            <div className="text-slate-400">
              {bet.adminResolutionNotes || 'This kind of bet is settled by hand.'}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
