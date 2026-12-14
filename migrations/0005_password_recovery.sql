ALTER TABLE email_outbox
  ALTER COLUMN assignment_id DROP NOT NULL,
  DROP CONSTRAINT email_outbox_kind_check,
  ADD CHECK (kind IN ('invite','course','reset')),
  ADD CHECK ((kind='reset') = (assignment_id IS NULL));
