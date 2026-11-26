-- Attachments (files/images) for a reply, stored as JSON metadata.
ALTER TABLE "Reply" ADD COLUMN "attachments" JSONB;
