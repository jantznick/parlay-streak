-- Recent results of more than one league. Everything saved so far is NBA.
ALTER TABLE "recent_games" ADD COLUMN "league" VARCHAR(50) NOT NULL DEFAULT 'nba';
DROP INDEX "recent_games_start_time_idx";
CREATE INDEX "recent_games_league_start_time_idx" ON "recent_games"("league", "start_time");
