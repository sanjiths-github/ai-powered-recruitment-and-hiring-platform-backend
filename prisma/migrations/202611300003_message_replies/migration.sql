-- Additive metadata only: existing message bodies and participant permissions remain intact.
ALTER TABLE "Message" ADD COLUMN "replyToId" UUID;
