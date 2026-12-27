-- two-step login: the secret (encrypted), whether it is on, the last code used, and the hashes of the spare codes
ALTER TABLE "users" ADD COLUMN "totp_secret" TEXT,
  ADD COLUMN "totp_on" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "totp_last" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "totp_codes" JSONB NOT NULL DEFAULT '[]';
