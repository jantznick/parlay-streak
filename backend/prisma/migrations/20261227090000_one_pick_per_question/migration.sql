-- A question can be picked once as a single pick, and once in any one parlay.
-- Every pick starts as 'selected' and leaves that status when its game starts, after which no pick can be made.
-- So these hold for all new picks and do not touch settled ones. Prisma's schema cannot describe a partial index.
-- If this stops on duplicates, the open double picks have to be removed by hand first.
CREATE UNIQUE INDEX "user_bet_selections_one_single_per_bet" ON "user_bet_selections"("user_id", "bet_id")
  WHERE "parlay_id" IS NULL AND "status" = 'selected';
CREATE UNIQUE INDEX "user_bet_selections_once_per_parlay" ON "user_bet_selections"("parlay_id", "bet_id")
  WHERE "parlay_id" IS NOT NULL AND "status" = 'selected';

-- Email addresses are saved and looked up in lower case from now on.
UPDATE "users" u SET "email" = lower("email")
  WHERE "email" <> lower("email")
    AND NOT EXISTS (SELECT 1 FROM "users" o WHERE o."id" <> u."id" AND lower(o."email") = lower(u."email"));
