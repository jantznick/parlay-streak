import { useCallback, useEffect, useRef, useState } from 'react';
import type { DailyBetsOverview } from '@shared/types';
import { api } from '../../services/api';
import { formatDateWithTime } from '../../utils/formatting';

interface DailyBetsPanelProps {
  selectedDate: string;
  onSelectDate: (day: string) => void;
  /** A run has finished, so the games on the page may have other bets */
  onChanged: () => void;
}

/** The coming week's automatic bets: how many each day has, how the last run went, and a button to run now. */
export function DailyBetsPanel({ selectedDate, onSelectDate, onChanged }: DailyBetsPanelProps) {
  const [overview, setOverview] = useState<DailyBetsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await api.getDailyBets();
      setOverview(response.data ?? null);
      setError(null);
    } catch (err: any) {
      setError(err.message || 'Failed to load the daily picks');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const running = overview?.running ?? false;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) onChanged();
    wasRunning.current = running;
    if (!running) return;
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, load]);

  const handleRun = async () => {
    try {
      await api.runDailyBets();
    } catch (err: any) {
      setError(err.message);
    }
    await load();
  };

  if (!overview) return error ? <p role="alert" className="mb-6 text-red-400">{error}</p> : null;
  const { lastRun } = overview;

  return (
    <section aria-labelledby="daily-bets-title" className="bg-slate-900 rounded-lg p-4 sm:p-6 mb-6">
      <div className="flex flex-col sm:flex-row sm:items-start gap-3 mb-4">
        <div className="flex-1">
          <h2 id="daily-bets-title" className="text-lg sm:text-xl font-semibold text-white">Daily picks</h2>
          <p className="text-sm text-slate-400 mt-1">
            {overview.automatic
              ? 'The app makes NBA picks for the coming week by itself, every morning and afternoon. Picks you edit or delete are left alone.'
              : 'Making picks by itself is switched off (FEATURE_DAILY_BETS).'}
          </p>
          <p className="text-sm text-slate-400 mt-1">
            {lastRun
              ? `Last run ${formatDateWithTime(lastRun.finishedAt)}: ${lastRun.summary.made} new, ${lastRun.summary.replaced} with a new line, ${lastRun.summary.kept} unchanged, ${lastRun.summary.closed} closed.`
              : 'It has not run yet.'}
          </p>
        </div>
        <button
          onClick={handleRun}
          disabled={running}
          className="px-4 py-2 bg-orange-600 hover:bg-orange-700 disabled:bg-slate-700 disabled:text-slate-400 text-white rounded-lg text-sm font-medium transition whitespace-nowrap"
        >
          {running ? 'Making picks...' : 'Make picks now'}
        </button>
      </div>

      {(error || (lastRun && lastRun.summary.problems.length > 0)) && (
        <ul role="alert" className="mb-4 text-sm text-yellow-400 space-y-1">
          {error && <li>{error}</li>}
          {lastRun?.summary.problems.slice(0, 5).map((problem) => <li key={problem}>{problem}</li>)}
        </ul>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
        {overview.days.map(({ day, games, bets }) => (
          <button
            key={day}
            onClick={() => onSelectDate(day)}
            aria-current={day === selectedDate ? 'date' : undefined}
            className={`text-left rounded-lg border px-3 py-2 transition ${
              day === selectedDate ? 'border-orange-500 bg-orange-500/10' : 'border-slate-700 bg-slate-800 hover:border-slate-600'
            }`}
          >
            <span className="block text-sm font-medium text-white">
              {new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
            </span>
            <span className="block text-xs text-slate-400 mt-0.5">
              {games === 0 ? 'No games' : `${bets} open, ${games} game${games === 1 ? '' : 's'}`}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
