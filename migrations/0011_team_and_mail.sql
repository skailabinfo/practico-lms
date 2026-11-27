ALTER TABLE "user" DROP CONSTRAINT user_role_check,
  ADD CHECK (role IN ('admin','editor','student'));
--> statement-breakpoint
ALTER TABLE invitations ALTER COLUMN assignment_id DROP NOT NULL;
--> statement-breakpoint
CREATE TABLE mail_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject text NOT NULL,
  body text NOT NULL,
  invitation boolean NOT NULL DEFAULT false
);
--> statement-breakpoint
CREATE UNIQUE INDEX mail_invitation_template ON mail_templates(invitation) WHERE invitation;
--> statement-breakpoint
CREATE TABLE mail_batches (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  subject text NOT NULL,
  body text NOT NULL
);
--> statement-breakpoint
ALTER TABLE email_outbox DROP CONSTRAINT email_outbox_kind_check,
  DROP CONSTRAINT email_outbox_check,
  ADD COLUMN batch_id uuid REFERENCES mail_batches(id) ON DELETE CASCADE,
  ADD CHECK (kind IN ('invite','course','reset','team','message')),
  ADD CHECK ((kind IN ('invite','course')) = (assignment_id IS NOT NULL)),
  ADD CHECK ((kind='message') = (batch_id IS NOT NULL));
