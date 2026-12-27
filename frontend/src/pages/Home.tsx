import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { SampleGame } from '@shared/types';
import { api } from '../services/api';
import { Header } from '../components/layout/Header';
import { Footer } from '../components/layout/Footer';
import { SampleBets } from '../components/home/SampleBets';
import { formatRelativeDay } from '../utils/formatting';
import { readPendingPicks, storePendingPicks, type PendingPick } from '../utils/pendingPicks';

const RULES = [
  { value: '+1', text: 'for every pick you get right.' },
  { value: '+16', text: 'for five picks combined, if all five hit. Two to four picks pay +2, +4 and +8.' },
  { value: '0', text: 'is where your streak goes after a miss.' },
];

/** The front page for visitors who are not signed in. The bets on it are the real, open ones. */
export function Home() {
  const [games, setGames] = useState<SampleGame[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [picks, setPicks] = useState<PendingPick[]>(readPendingPicks);

  const load = () => {
    setFailed(false);
    api
      .getSampleBets()
      .then((response) => setGames(response.data?.games ?? []))
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  const handlePick = (pick: PendingPick) => {
    const others = picks.filter((p) => p.betId !== pick.betId);
    const takenBack = picks.some((p) => p.betId === pick.betId && p.side === pick.side);
    const next = takenBack ? others : [...others, pick];
    setPicks(next);
    storePendingPicks(next);
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col">
      <Header />

      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-16 space-y-14 sm:space-y-20">
        <section className="max-w-2xl">
          <h1 className="text-4xl sm:text-5xl font-bold leading-tight text-white text-balance">Pick a side. Keep the streak alive.</h1>
          <p className="mt-4 text-lg text-slate-300">
            Call what happens in real NBA games and see how long you can stay right. It is free, and there is no money in it: you play for
            your streak.
          </p>
        </section>

        <section aria-labelledby="samples-title">
          <h2 id="samples-title" className="text-2xl sm:text-3xl font-bold text-white">
            {games?.length ? `${formatRelativeDay(games[0].startTime)}'s picks` : 'Next picks'}
          </h2>
          {games?.length ? (
            <>
              <p className="mt-2 mb-6 text-slate-400">Try one: tap the side you believe in. Each pick closes when its game starts.</p>
              <SampleBets games={games} picks={picks} onPick={handlePick} />
            </>
          ) : failed ? (
            <div className="mt-4 text-slate-300">
              <p role="alert">The picks could not be loaded.</p>
              <button onClick={load} className="mt-3 px-4 py-2 bg-slate-800 hover:bg-slate-700 rounded-lg text-white transition">
                Try again
              </button>
            </div>
          ) : (
            <p className="mt-4 text-slate-400">
              {games ? 'No picks are open right now. New ones appear here when the next games are up to a week away.' : 'Loading...'}
            </p>
          )}
        </section>

        <section aria-labelledby="rules-title">
          <h2 id="rules-title" className="text-2xl sm:text-3xl font-bold text-white">How a streak grows</h2>
          <dl className="mt-6 grid gap-6 sm:grid-cols-3">
            {RULES.map(({ value, text }) => (
              <div key={value}>
                <dt className="text-4xl font-bold text-orange-500 tabular-nums">{value}</dt>
                <dd className="mt-2 text-slate-300">{text}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-8">
            <Link to="/leaderboards" className="font-medium text-orange-400 hover:text-orange-300">
              See the leaderboards
            </Link>
          </p>
        </section>
      </main>

      {picks.length > 0 && (
        <div className="sticky bottom-0 z-40 border-t border-slate-700 bg-slate-900/95 backdrop-blur" role="status">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row sm:items-center gap-3">
            <p className="flex-1 min-w-0 text-white">
              {picks.length === 1 ? (
                <>
                  Your pick: <span className="font-semibold">{picks[0].label}</span>.
                </>
              ) : (
                <span className="font-semibold">{picks.length} picks made.</span>
              )}{' '}
              <span className="text-slate-300">Create a free account to make {picks.length === 1 ? 'it' : 'them'} count.</span>
            </p>
            <div className="flex gap-2">
              <Link
                to="/register"
                className="flex-1 sm:flex-none text-center px-3 sm:px-5 py-2.5 whitespace-nowrap bg-orange-600 hover:bg-orange-700 text-white rounded-lg font-semibold transition"
              >
                Create account
              </Link>
              <Link
                to="/login"
                className="flex-1 sm:flex-none text-center px-3 sm:px-5 py-2.5 whitespace-nowrap bg-slate-800 hover:bg-slate-700 text-white rounded-lg font-medium transition"
              >
                Sign in
              </Link>
            </div>
          </div>
        </div>
      )}

      <Footer />
    </div>
  );
}
