-- where the visitor came from (ad link tags, referrer, landing page) and why a cancelled request was lost
ALTER TABLE "bookings" ADD COLUMN "came_from" JSONB,
  ADD COLUMN "lost_reason" TEXT;
