-- When the result happened (streaks follow this order, not the order results came in),
-- and which single pick it was for. One row per pick, so a pick can never count twice.
ALTER TABLE "streak_history" ADD COLUMN "event_time" TIMESTAMP(3);
UPDATE "streak_history" SET "event_time" = "created_at";
ALTER TABLE "streak_history" ALTER COLUMN "event_time" SET NOT NULL;

ALTER TABLE "streak_history" ADD COLUMN "selection_id" TEXT;
CREATE UNIQUE INDEX "streak_history_selection_id_key" ON "streak_history"("selection_id");
ALTER TABLE "streak_history" ADD CONSTRAINT "streak_history_selection_id_fkey" FOREIGN KEY ("selection_id") REFERENCES "user_bet_selections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
