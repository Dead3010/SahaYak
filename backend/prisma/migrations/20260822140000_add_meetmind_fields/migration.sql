-- MeetMind AI-analysis fields on Meeting (populated via POST /api/meetings/ingest).
-- Idempotent: dev DB already had these (added via db push); production applies them here.
ALTER TABLE "Meeting"
  ADD COLUMN IF NOT EXISTS "source" TEXT,
  ADD COLUMN IF NOT EXISTS "summary" TEXT,
  ADD COLUMN IF NOT EXISTS "topic" TEXT,
  ADD COLUMN IF NOT EXISTS "priority" TEXT,
  ADD COLUMN IF NOT EXISTS "sentiment" TEXT,
  ADD COLUMN IF NOT EXISTS "conclusion" TEXT,
  ADD COLUMN IF NOT EXISTS "durationEstimate" TEXT,
  ADD COLUMN IF NOT EXISTS "actionItems" JSONB,
  ADD COLUMN IF NOT EXISTS "keyDecisions" JSONB,
  ADD COLUMN IF NOT EXISTS "mom" JSONB,
  ADD COLUMN IF NOT EXISTS "conversationFlow" JSONB,
  ADD COLUMN IF NOT EXISTS "speakerSentiments" JSONB,
  ADD COLUMN IF NOT EXISTS "membersCount" INTEGER,
  ADD COLUMN IF NOT EXISTS "memberNames" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "transcript" TEXT,
  ADD COLUMN IF NOT EXISTS "screenshotUrl" TEXT;
