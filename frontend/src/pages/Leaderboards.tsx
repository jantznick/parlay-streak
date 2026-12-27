import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { LEADERBOARDS, type Leaderboard, type LeaderboardEntry, type LeaderboardName } from '@shared/types';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { Header } from '../components/layout/Header';
import { Footer } from '../components/layout/Footer';

const REFRESH_MS = 30_000;

const BOARDS: Record<LeaderboardName, { label: string; about: string; unit: string; empty: string }> = {
  'current-streak': {
    label: '🔥 Current streak',
    about: "Who's hot right now: the longest active streak wins.",
    unit: 'Streak',
    empty: 'Nobody has a streak going right now.',
  },
  'longest-streak': {
    label: '👑 Longest ever',
    about: 'All-time legends: the longest streak each player has ever had.',
    unit: 'Streak',
    empty: 'No streaks yet.',
  },
  'hot-hand': {
    label: '⚡ Hot hand',
    about: 'Fastest streak growth, in points per hour over the last 24 hours. After a loss, growth counts from 0.',
    unit: 'Per hour',
    empty: 'No streak has grown in the last 24 hours.',
  },
  'total-points': {
    label: '⭐ Total points',
    about: 'Every streak point ever won. Losing a streak takes nothing away.',
    unit: 'Points',
    empty: 'No points yet.',
  },
  monthly: {
    label: '📅 This month',
    about: 'Longest streak of the month. Everyone starts fresh from 0 on the 1st.',
    unit: 'Best streak',
    empty: 'No streaks yet this month.',
  },
  weekly: {
    label: '⏰ This week',
    about: 'Longest streak of the week. Everyone starts fresh from 0 on Monday.',
    unit: 'Best streak',
    empty: 'No streaks yet this week.',
  },
};

function Row({ entry }: { entry: LeaderboardEntry }) {
  return (
    <tr className={entry.isYou ? 'bg-orange-900/30' : undefined}>
      <td className="py-3 pl-4 sm:pl-6 pr-2 w-16 font-semibold text-slate-400 tabular-nums">{entry.rank}</td>
      <td className="py-3 px-2 text-white break-all">
        {entry.username}
        {entry.isBot && (
          <span className="ml-2 rounded border border-sky-500 px-1.5 py-0.5 text-xs font-semibold text-sky-300">Bot</span>
        )}
        {entry.isYou && <span className="ml-2 text-sm font-medium text-orange-400">You</span>}
      </td>
      <td className="py-3 pl-2 pr-4 sm:pr-6 text-right font-bold text-white tabular-nums whitespace-nowrap">
        {entry.gained === undefined ? entry.value : entry.value.toFixed(2)}
        {entry.gained !== undefined && (
          <span className="block text-xs font-normal text-slate-400">+{entry.gained} in 24 hours</span>
        )}
      </td>
    </tr>
  );
}

export function Leaderboards() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const asked = searchParams.get('board') as LeaderboardName;
  const board = LEADERBOARDS.includes(asked) ? asked : 'current-streak';

  const [data, setData] = useState<Leaderboard | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const response = await api.getLeaderboard(board);
        if (!current) return;
        setData(response.data ?? null);
        setError(null);
      } catch (err: any) {
        if (current) setError(err.message || 'Failed to load the leaderboard');
      }
    };
    setError(null);
    load();
    const timer = setInterval(() => {
      if (!document.hidden) load();
    }, REFRESH_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [board, user?.id]);

  const { about, unit, empty } = BOARDS[board];
  const shown = data?.board === board ? data : null;
  const youBelow = shown?.you && !shown.entries.some((entry) => entry.isYou) ? shown.you : null;

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col">
      <Header />

      <main className="flex-1 w-full max-w-4xl px-4 sm:px-6 lg:px-8 py-6 sm:py-12 mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold text-white mb-6">Leaderboards</h1>

        <nav aria-label="Leaderboards" className="flex flex-wrap gap-2 mb-6">
          {LEADERBOARDS.map((name) => (
            <button
              key={name}
              onClick={() => setSearchParams({ board: name }, { replace: true })}
              aria-current={name === board ? 'page' : undefined}
              className={`px-3 py-2 rounded-lg text-sm font-medium transition ${
                name === board ? 'bg-orange-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              {BOARDS[name].label}
            </button>
          ))}
        </nav>

        <p className="text-sm sm:text-base text-slate-400 mb-4">
          {about}
          {shown?.periodStart && (
            <>
              {' '}
              Since{' '}
              {new Date(shown.periodStart).toLocaleDateString('en-US', {
                timeZone: 'America/New_York',
                weekday: 'long',
                month: 'long',
                day: 'numeric',
              })}
              .
            </>
          )}
        </p>

        {error && (
          <p role="alert" className="mb-4 text-sm text-red-400">
            {shown ? `Could not refresh: ${error}` : error}
          </p>
        )}
        {!shown && !error && <p className="text-slate-400">Loading...</p>}

        {shown && (
          <div className="bg-slate-900 rounded-lg border border-slate-800 overflow-hidden">
            {shown.entries.length === 0 ? (
              <p className="p-6 text-center text-slate-400">{empty}</p>
            ) : (
              <table className="w-full">
                <thead>
                  <tr className="text-left text-sm text-slate-400 border-b border-slate-800">
                    <th scope="col" className="py-3 pl-4 sm:pl-6 pr-2 font-medium">Rank</th>
                    <th scope="col" className="py-3 px-2 font-medium">Player</th>
                    <th scope="col" className="py-3 pl-2 pr-4 sm:pr-6 font-medium text-right">{unit}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {shown.entries.map((entry) => (
                    <Row key={entry.username} entry={entry} />
                  ))}
                  {youBelow && (
                    <>
                      <tr aria-hidden="true">
                        <td colSpan={3} className="py-1 text-center text-slate-500">...</td>
                      </tr>
                      <Row entry={youBelow} />
                    </>
                  )}
                </tbody>
              </table>
            )}
          </div>
        )}

        {shown?.entries.some((entry) => entry.isBot) && (
          <p className="mt-4 text-sm text-slate-400">
            Players marked Bot are computer players run by Parlay Streak, not people. Can you beat them?
          </p>
        )}

        {shown && user && !shown.you && (
          <p className="mt-4 text-sm text-slate-400">
            You are not on this board right now. <Link to="/" className="text-orange-400 hover:text-orange-300">Make a pick</Link> to
            get on it.
          </p>
        )}
      </main>

      <Footer />
    </div>
  );
}
