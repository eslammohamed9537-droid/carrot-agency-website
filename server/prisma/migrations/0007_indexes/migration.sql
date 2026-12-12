-- small helper indexes: bookings by status, a person's notification devices, old content versions by date
CREATE INDEX IF NOT EXISTS "bookings_status_idx" ON "bookings"("status");
CREATE INDEX IF NOT EXISTS "push_subs_user_id_idx" ON "push_subs"("user_id");
CREATE INDEX IF NOT EXISTS "content_versions_saved_at_idx" ON "content_versions"("saved_at");
