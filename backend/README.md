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


## Automatic settling

While the server runs, it checks started NBA games every 5 minutes and settles comparison and over/under bets by itself: teams or players, with or without a spread, for the full game, a quarter, a half or overtime. Results come from ESPN's free game summary, the same source as the admin Resolve button. Nothing is settled before the game is final, quarter bets included, because baskets are sometimes corrected later in the game.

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

A parlay finishes when all its legs are settled, by the Resolve button or automatically. One lost leg loses it, but it stays open until the last leg is settled. Voided and pushed legs drop out, so a 3-leg parlay with one voided leg pays as a 2-leg one; with no legs left it is void and any insurance cost is given back.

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

## Tests

```bash
npm test                                             # rules only
TEST_DATABASE_URL=postgresql://... npm test          # also full passes; run `prisma migrate deploy` on it first; ERASES games and users in that database
npm run replay-settling -- 2025-01-05 2025-01-25     # replay past NBA days, no database needed
TEST_DATABASE_URL=postgresql://... npm run replay-parlays -- 2025-01-05 2025-01-25   # made-up players, parlays and streaks; ERASES as above
```
