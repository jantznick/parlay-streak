# Parlay Streak Backend API

## Installation

```bash
cd backend
npm install
```

### Required Packages

```bash
npm install express cors helmet compression express-session connect-pg-simple @prisma/client bcrypt socket.io uuid winston dotenv joi pg swagger-jsdoc swagger-ui-express
npm install -D typescript @types/express @types/node @types/cors @types/bcrypt @types/express-session @types/uuid @types/pg @types/swagger-jsdoc @types/swagger-ui-express nodemon ts-node prisma tsconfig-paths
```

## Setup

1. Copy `env.example` to `.env` and configure your environment variables:
   ```bash
   cp env.example .env
   ```
2. Start PostgreSQL in Docker:
   ```bash
   npm run docker:db
   ```
3. Run Prisma migrations:
   ```bash
   npx prisma migrate dev
   ```
4. Generate Prisma client:
   ```bash
   npx prisma generate
   ```

## Development

```bash
npm run dev
```

Server will run on `http://localhost:3001`

## Available Scripts

- `npm run dev` - Start development server with hot reload
- `npm run build` - Build for production
- `npm start` - Run production build
- `npm run prisma:generate` - Generate Prisma client
- `npm run prisma:migrate` - Run database migrations
- `npm run prisma:studio` - Open Prisma Studio (database GUI)

## API Documentation

Swagger documentation available at: `http://localhost:3001/api-docs`

## Project Structure

```
backend/
├── src/
│   ├── index.ts              # Entry point
│   ├── app.ts                # Express app setup
│   ├── routes/               # API routes
│   ├── controllers/          # Route controllers
│   ├── middleware/           # Custom middleware
│   ├── services/             # Business logic
│   ├── utils/                # Utility functions
│   ├── types/                # TypeScript types
│   └── config/               # Configuration files
├── prisma/
│   ├── schema.prisma         # Database schema
│   └── migrations/           # Database migrations
└── swagger/                  # Swagger/OpenAPI definitions
```


## Daily bets

While the server runs, it makes NBA bets for the coming 7 days by itself: at the first check after 6 AM and after 3 PM US Eastern, so injury news of the day counts before most games. Up to 6 bets per game, the main one first. The rules are in `src/services/dailyBets/betRules.ts`.

| Bet | Line |
|-----|------|
| Five odd matchups: two different numbers against each other (`matchups.ts`; each league's kinds in `nba.ts`, `nhl.ts`, `nfl.ts`) | The smallest head start that makes it even |
| One player's number | Leans to "over" on purpose |
| Too few good matchups: who of two opponents scores more, one team's points, one player's number | Even |

Never one team's score against the other's: not who wins, not by how much, not for a part of the game (`isScoreAgainstScore`). The admin routes refuse it too. A run first removes open ones an older version made, unless somebody picked them.

- **Numbers:** each team's and player's last 10 games, from results of the last 25 days. A finished game is read once and kept in `recent_games` for 45 days. A team needs 5 games before it gets bets.
- **Lines** end in .5, so they cannot be hit exactly. No side may look better than 70 percent. Only the last kind in the table is marked `level: 'easier'`.
- **Checked** on 251 games from November 7 to December 25, 2026: the leaning side of the "even" bets won 50 percent of 1,246, that of the "easier" ones 64 percent of 244.
- **Players** must be on the active roster with no injury listed ("day-to-day" counts as injured), average 22 minutes, and have played in one of the team's last two games. A player is in one bet per game at most.
- **A picked bet never changes.** If its player is ruled out or the game is called off, it takes no new picks (`closed_reason`) and settling voids it as usual. An unpicked bet is replaced under a new id when its line changes, so nobody picks a line they did not see.
- **An admin's word is final.** An edited bet is left alone, a deleted one is not made again, and one added by hand is not doubled. The admin page shows the week and has "Make bets now".
- **Errors:** if a roster cannot be read, that game keeps the bets it has. If a day's schedule cannot be read, the run is tried again after 15 minutes. Problems are listed on the admin page.

- **College basketball** (men and women, `college.ts`): only games where both teams are in the top 25. Set `COLLEGE_GAMES` to `one-ranked` for every game with a top 25 team, or `off` for none. ESPN lists no injuries here, so only players from the team's last game are used. Games that already have picks keep them. College football is left out: this season 9 percent of the regulars missed the next game, so too many picks would be void.

Turn it off with `FEATURE_DAILY_BETS=false`; bets already made stay. `npm run make-daily-bets` runs it once without the server. `npm run check-daily-bets` replays the rules on the saved results and prints how often the leaning side won.

`GET /api/bets/samples` gives the home page up to 4 of these bets, for the next day that has open ones.

## Sports data

Schedules, scores and rosters come from one replaceable part, `src/services/sportsData`. Today that is ESPN, whose terms allow personal use only: fine for building and testing at home, not for a business. To change it, write a class with the methods of `SportsDataSource`, add it to `index.ts` and set `SPORTS_DATA_SOURCE`. Two things to know:

- `getGameData`, which settling reads, still has ESPN's shape. A new source has to translate into it, or `autoSettleRules.ts` and `shared/config/sports` change with it.
- Team and player ids differ between sources, so let open bets settle first, then empty `recent_games` and `daily_bets_runs`.

## Bots

`PUT /api/admin/players/:username/bot` with `{"isBot": true}` marks a house player. Every leaderboard then shows "Bot" next to the name and says that these are computer players. There are none yet.

## Automatic settling

While the server runs, it checks started NBA, NHL, NFL and college basketball games every 5 minutes and settles comparison and over/under bets by itself: teams or players, with or without a spread, for the full game, a quarter, a half or overtime. Results come from ESPN's free game summary, the same source as the admin Resolve button. A bet on a quarter, half or period is settled once that is over and the next one has started (or 10 minutes later), and compared with the final numbers after the game. In basketball that goes for points and shots only: rebounds, assists, steals, blocks and turnovers are the scorer's judgement and still change during the game, so those wait for the end.

| Number | Read from | Settled after the last play | Checked against |
|--------|-----------|-----------------------------|-----------------|
| Team points, any period | the score per quarter | 10 minutes | the final score |
| Other full-game numbers | the box score | 30 minutes | players must add up to their team |
| Other quarter, half and overtime numbers | counted from the play-by-play | 30 minutes | the same count over the whole game must equal the box score |

- **Exactly on the line** is a push. The 2nd half is Q3 and Q4, without overtime, as the published rules say.
- **Postponed or canceled:** left pending with a note, then voided if that has not changed 24 hours after the planned start.
- **Voided:** bets on a player who did not play, and overtime bets when there was no overtime. A player who played but not in that quarter has 0. The published rules do not cover these.
- **Doubtful** (numbers that do not add up, a player who is not listed, a tie, no result after 12 hours): never settled. It is listed under "Needs a look" on the admin page with the reason.
- **Corrected afterwards:** 36 hours after the start each settled bet is compared with ESPN once more. A settled result never changes by itself; if it would end differently now, the bet is on the same list for 14 days with both numbers, and an admin can correct it.
- **By hand:** event bets and other leagues, with "Enter result" (below).

Turn it off with `FEATURE_AUTO_SETTLE=false`. The rules are in `src/services/autoSettleRules.ts`, and how each number is read is in `shared/config/sports/basketball.ts`.

### Entering a result by hand

"Enter result" on the admin page (`POST /api/admin/bets/:betId/settle-by-hand`) settles an unsettled bet with a winning side, a push or a void, event bets included. A reason is required; it is kept with the admin's name and the time in the bet's `metadata.settledByHand`, which only admins receive. Picks, parlays and streaks are updated by the same code as automatic settling, dated by the end of the game (2.5 hours after the start if the end is not known).

A void is possible once the game has started or is postponed or canceled. A result needs a finished game, or 12 hours since the start. 

### Correcting a settled result

"Correct" on a settled bet (`POST /api/admin/bets/:betId/correct`) gives it another result, with a required reason. In one transaction, everything the bet did to each player who picked it is taken back, its finished parlays are opened again, and both are counted anew with the new outcome. Streaks are then worked out again from the bet's own place in time, so results that came later move along; points and leaderboards follow. A correction can itself be corrected. Each one is kept in the bet's `metadata.corrections` with the old and new result, who, when and why.

Insurance keeps the price that was paid, even if the streak was a different one after the correction. The 36-hour comparison with ESPN skips corrected bets. The code is in `src/services/betCorrection.service.ts`.

## Parlays and streaks

A parlay is lost at its first miss, whatever else is still being played. Otherwise it finishes when all its legs are settled, by the Resolve button or automatically. Voided and pushed legs drop out, so a 3-leg parlay with one voided leg pays as a 2-leg one; with no legs left it is void and any insurance cost is given back.

Streaks follow the order games ended, not the order results came in. Every result is one row in `streak_history`, and the streak is worked out again from those rows each time, so counting twice is not possible and a late result lands in the right place. The rules are in `src/services/streakRules.ts`.

## Leaderboards

`GET /api/leaderboards/:board`, open to everyone; signed-in players also get their own place. Nothing is stored for it: every request reads the players' streaks and `streak_history`, so a place changes as soon as a result is counted. It returns usernames and streak data only. Turn it off with `FEATURE_PUBLIC_LEADERBOARDS=false`.

| Board | Ranked by |
|-------|-----------|
| `current-streak` | the streak now |
| `longest-streak` | the longest streak ever |
| `hot-hand` | how much the streak now has grown in the last 24 hours, per hour; after a loss, counted from 0 |
| `total-points` | all streak points ever won; losses and insurance take nothing off |
| `monthly`, `weekly` | the longest streak built since the 1st, or since Monday, everyone starting from 0 (midnight US Eastern) |

A result belongs to the time its game ended. Ties share a rank, players with 0 are not listed, and 50 are shown. The rules are in `src/services/leaderboardRules.ts`.

## Sign-in limits

`src/middleware/authLimits.ts`. Per account: 5 wrong passwords in 15 minutes, 5 mails an hour, 10 mails a day. Per internet address: 20 wrong passwords in 15 minutes, 20 mail requests an hour. After that the answer is 429 with how long to wait. Right passwords do not count. The counts are in memory: a restart clears them, and more than one server would need a shared store.

In production the address comes from the one proxy in front (`trust proxy` is 1 in `src/app.ts`). With more proxies, change that number, or everyone shares one count. Outside production the proxy is not trusted, so everyone behind it does share one.

## Tests

```bash
npm test                                             # rules only
TEST_DATABASE_URL=postgresql://... npm test          # also full passes; run `prisma migrate deploy` on it first; ERASES games and users in that database
npm run replay-settling -- 2025-01-05 2025-01-25     # replay past NBA days, no database needed
TEST_DATABASE_URL=postgresql://... npm run replay-parlays -- 2025-01-05 2025-01-25   # made-up players, parlays and streaks; ERASES as above
```
