-- This migration used to be dated 20250120000000, before the one that creates "users",
-- so setting up an empty database failed. Databases that already ran it under the old
-- name run it once more under this one, so it does nothing when the columns exist.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'email_verified'
  ) THEN
    ALTER TABLE "users" ADD COLUMN "email_verified" BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE "users" ADD COLUMN "email_verification_token" VARCHAR(64);
    ALTER TABLE "users" ADD COLUMN "email_verification_expires" TIMESTAMP(3);

    CREATE UNIQUE INDEX "users_email_verification_token_key" ON "users"("email_verification_token");

    -- Users from before email verification existed count as verified, so they are not locked out
    UPDATE "users" SET "email_verified" = true;
  END IF;
END $$;
