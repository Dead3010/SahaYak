-- CreateEnum
CREATE TYPE "TicketType" AS ENUM ('LEAD', 'REPORT', 'GENERAL');

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "type" "TicketType" NOT NULL DEFAULT 'GENERAL';
