-- following up with clients: a date to call back, who is responsible, where the request came from,
-- and a history of notes and changes: [{ id, at, by, t: note|status|follow|assign|edit|created, ... }]
ALTER TABLE "bookings" ADD COLUMN "follow_up_at" TIMESTAMP(3),
  ADD COLUMN "assignee_email" TEXT,
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'form',
  ADD COLUMN "log" JSONB NOT NULL DEFAULT '[]';

-- the old single note becomes the first note of the history ("notes" itself is no longer used)
UPDATE "bookings" SET "log" = jsonb_build_array(jsonb_build_object(
  'id', 'old', 'at', to_char("updated_at", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'by', coalesce("handled_by_email", ''), 't', 'note', 'text', "notes"))
  WHERE coalesce("notes", '') <> '';

ALTER TABLE "bookings" DROP CONSTRAINT "bookings_status_ok";
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_status_ok" CHECK ("status" IN ('new', 'contacted', 'no_answer', 'waiting', 'confirmed', 'done', 'cancelled'));

CREATE INDEX "bookings_follow_up_at_idx" ON "bookings"("follow_up_at");
