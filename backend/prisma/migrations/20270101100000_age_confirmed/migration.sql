-- When the player said at sign-up to be 18 or older. The age itself is not kept. Empty: joined before this was asked.
ALTER TABLE "users" ADD COLUMN "age_confirmed_at" TIMESTAMP(3);
