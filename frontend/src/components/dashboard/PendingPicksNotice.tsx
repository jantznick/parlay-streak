import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useBets } from '../../context/BetsContext';
import { formatRelativeDay, toDateString } from '../../utils/formatting';
import { readPendingPicks, savePendingPicks, type SavedPicks } from '../../utils/pendingPicks';

/**
 * Saves the picks made on the home page before signing in, and says how that went. Players have to confirm their
 * email address before they can pick, so until then the picks keep waiting.
 */
export function PendingPicksNotice() {
  const { user } = useAuth();
  const verified = user?.emailVerified;
  const { triggerRefresh, setSelectedDate } = useBets();
  const [result, setResult] = useState<SavedPicks | null>(null);

  useEffect(() => {
    if (!verified) return;
    savePendingPicks().then((done) => {
      if (done.saved.length === 0 && done.failed.length === 0) return;
      setResult(done);
      if (done.saved.length > 0) {
        // Show the day the picks are on, so they are in view
        setSelectedDate(toDateString(new Date(done.saved[0].startTime)));
        triggerRefresh();
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verified]);

  const waiting = verified ? [] : readPendingPicks();
  if (waiting.length > 0) {
    return (
      <p role="status" className="mb-8 rounded-lg border border-slate-700 bg-slate-900 p-4 text-white">
        {waiting.length === 1 ? (
          <>
            Your pick <span className="font-semibold">{waiting[0].label}</span> is waiting.
          </>
        ) : (
          `Your ${waiting.length} picks are waiting.`
        )}{' '}
        Confirm your email address before the game starts to make {waiting.length === 1 ? 'it' : 'them'} count.
      </p>
    );
  }

  if (!result) return null;
  return (
    <div role="status" className="mb-8 rounded-lg border border-slate-700 bg-slate-900 p-4 flex items-start gap-4">
      <ul className="flex-1 space-y-1 text-sm sm:text-base">
        {result.saved.map((pick) => (
          <li key={pick.betId} className="text-white">
            Saved for {formatRelativeDay(pick.startTime).replace(/^T/, 't')}:{' '}
            <span className="font-semibold">{pick.label}</span>. <span className="text-slate-400">{pick.question}</span>
          </li>
        ))}
        {result.failed.map(({ pick, reason }) => (
          <li key={pick.betId} className="text-amber-300">
            Not saved: {pick.label}. {reason}
          </li>
        ))}
      </ul>
      <button onClick={() => setResult(null)} aria-label="Close" className="text-xl leading-none text-slate-400 hover:text-white">
        ×
      </button>
    </div>
  );
}
