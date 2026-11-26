-- Add a human-readable, auto-incrementing ticket number.
-- SERIAL creates a sequence, sets NOT NULL + default nextval, and backfills
-- existing rows with sequential values (data-preserving).
ALTER TABLE "Ticket" ADD COLUMN "number" SERIAL NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "Ticket_number_key" ON "Ticket"("number");
