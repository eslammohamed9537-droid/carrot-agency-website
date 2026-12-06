-- phones and computers that get a notification for each new booking (Web Push)
CREATE TABLE "push_subs" (
  "id" SERIAL PRIMARY KEY,
  "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "push_subs_endpoint_key" ON "push_subs"("endpoint");

-- small server settings (the Web Push keys are made on the first start and kept here)
CREATE TABLE "app_settings" (
  "key" TEXT PRIMARY KEY,
  "value" TEXT NOT NULL
);
