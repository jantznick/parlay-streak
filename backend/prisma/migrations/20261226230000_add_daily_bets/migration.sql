-- AlterTable
ALTER TABLE "bets" ADD COLUMN     "auto_key" VARCHAR(100),
ADD COLUMN     "closed_reason" VARCHAR(255),
ADD COLUMN     "hint" VARCHAR(255),
ADD COLUMN     "level" VARCHAR(10),
ADD COLUMN     "source" VARCHAR(10) NOT NULL DEFAULT 'admin';

-- AlterTable
ALTER TABLE "games" ADD COLUMN     "removed_auto_bets" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "is_bot" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "recent_games" (
    "external_id" VARCHAR(255) NOT NULL,
    "start_time" TIMESTAMP(3) NOT NULL,
    "data" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recent_games_pkey" PRIMARY KEY ("external_id")
);

-- CreateTable
CREATE TABLE "daily_bets_runs" (
    "id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "ok" BOOLEAN NOT NULL DEFAULT false,
    "summary" JSONB,

    CONSTRAINT "daily_bets_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recent_games_start_time_idx" ON "recent_games"("start_time");

-- CreateIndex
CREATE INDEX "daily_bets_runs_started_at_idx" ON "daily_bets_runs"("started_at");

-- CreateIndex
CREATE UNIQUE INDEX "bets_game_id_auto_key_key" ON "bets"("game_id", "auto_key");

