-- Meetings: schedule/track meetings with customers/leads.
CREATE TYPE "MeetingStatus" AS ENUM ('UPCOMING', 'DONE', 'CANCELLED');

CREATE TABLE "Meeting" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "withName" TEXT NOT NULL,
    "withContact" TEXT,
    "agenda" TEXT,
    "status" "MeetingStatus" NOT NULL DEFAULT 'UPCOMING',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Meeting_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
