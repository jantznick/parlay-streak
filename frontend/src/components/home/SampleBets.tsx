import type { SampleGame } from '@shared/types';
import { BetHint } from '../bets/BetHint';
import { BetSelectionCard } from '../bets/BetSelectionCard';
import { getBetSideLabels } from '../../utils/betSides';
import { formatTime } from '../../utils/formatting';
import type { PendingPick } from '../../utils/pendingPicks';

interface SampleBetsProps {
  games: SampleGame[];
  picks: PendingPick[];
  /** Picking the chosen side again takes the pick back */
  onPick: (pick: PendingPick) => void;
}

export function SampleBets({ games, picks, onPick }: SampleBetsProps) {
  return (
    <ul className="grid gap-4 md:grid-cols-2">
      {games.flatMap((game) =>
        game.bets.map((bet) => {
          const { side1, side2 } = getBetSideLabels(bet, game);
          const picked = picks.find((pick) => pick.betId === bet.id)?.side;
          return (
            <li key={bet.id} className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-6">
              <p className="text-sm text-slate-400">
                {game.awayTeam} at {game.homeTeam}, {formatTime(game.startTime)}
              </p>
              <div className="flex-1 space-y-2">
                <h3 className="text-lg font-semibold leading-snug text-white">{bet.displayText}</h3>
                <BetHint bet={bet} />
              </div>
              <div className="flex gap-2" role="group" aria-label={bet.displayText}>
                {[side1, side2].map((side) => (
                  <BetSelectionCard
                    key={side.value}
                    side={side.value}
                    label={side.label}
                    isSelected={picked === side.value}
                    disabled={false}
                    onClick={() =>
                      onPick({ betId: bet.id, side: side.value, label: side.label, question: bet.displayText, startTime: game.startTime })
                    }
                  />
                ))}
              </div>
            </li>
          );
        })
      )}
    </ul>
  );
}
