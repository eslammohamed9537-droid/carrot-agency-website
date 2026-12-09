-- the agreed price and the deposit paid, in Egyptian pounds
ALTER TABLE "bookings" ADD COLUMN "price" INTEGER,
  ADD COLUMN "deposit" INTEGER,
  ADD CONSTRAINT "bookings_money_check" CHECK ((price IS NULL OR price BETWEEN 0 AND 100000000) AND (deposit IS NULL OR deposit BETWEEN 0 AND 100000000));
