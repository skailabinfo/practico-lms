CREATE TABLE mail_dispatches (
  id uuid PRIMARY KEY,
  review_version text NOT NULL
);
--> statement-breakpoint
ALTER TABLE mail_batches ADD COLUMN dispatch_id uuid REFERENCES mail_dispatches(id);
--> statement-breakpoint
CREATE UNIQUE INDEX mail_dispatch_group ON mail_batches(dispatch_id, group_id) WHERE dispatch_id IS NOT NULL;
