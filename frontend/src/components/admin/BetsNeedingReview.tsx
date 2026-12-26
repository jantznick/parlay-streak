import { formatDateWithTime } from '../../utils/formatting';
import type { ReviewBet } from '../../interfaces';

/** Bets that could not be settled automatically, and settled ones whose numbers were corrected afterwards */
export function BetsNeedingReview({ bets, onSettleByHand }: { bets: ReviewBet[]; onSettleByHand: (bet: ReviewBet) => void }) {
  if (bets.length === 0) return null;

  return (
    <div className="bg-yellow-900/20 border border-yellow-800 rounded-lg p-4 mb-6">
      <h2 className="text-yellow-400 font-semibold mb-2">Needs a look ({bets.length})</h2>
      <ul className="space-y-2">
        {bets.map((bet) => (
          <li key={bet.id} className="text-sm flex items-start justify-between gap-3">
            <div>
              <div className="text-white">
                {bet.displayTextOverride || bet.displayText}
                <span className="text-slate-400">
                  {' '}• {bet.game.awayTeam} @ {bet.game.homeTeam} • {formatDateWithTime(bet.game.startTime)}
                </span>
              </div>
              <div className="text-slate-400">
                {bet.adminResolutionNotes || 'Not settled yet.'}
              </div>
            </div>
            {bet.outcome === 'pending' && (
              <button
                onClick={() => onSettleByHand(bet)}
                className="px-3 py-1.5 text-xs bg-slate-700 hover:bg-slate-600 text-white rounded transition whitespace-nowrap"
              >
                Enter result
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
