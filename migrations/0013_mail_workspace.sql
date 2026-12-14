ALTER TABLE mail_templates
  ADD COLUMN format text NOT NULL DEFAULT 'text' CHECK (format IN ('text','html')),
  ADD COLUMN repeat_access boolean NOT NULL DEFAULT false CHECK (NOT (repeat_access AND invitation)),
  ADD COLUMN revision uuid NOT NULL DEFAULT gen_random_uuid();
--> statement-breakpoint
CREATE UNIQUE INDEX mail_repeat_template ON mail_templates(repeat_access) WHERE repeat_access;
--> statement-breakpoint
INSERT INTO mail_templates(subject,body,invitation) VALUES ('Приглашение в Practico','Здравствуйте, {{имя}}! Вам открыт курс «{{курс}}» в группе «{{группа}}».',true)
ON CONFLICT(invitation) WHERE invitation DO NOTHING;
--> statement-breakpoint
INSERT INTO mail_templates(subject,body,repeat_access) VALUES ('Ваш доступ к Practico','Здравствуйте, {{имя}}! Отправляем вам доступ к курсу «{{курс}}».',true);
--> statement-breakpoint
ALTER TABLE mail_batches ADD COLUMN format text NOT NULL DEFAULT 'text',
  ADD COLUMN purpose text NOT NULL DEFAULT 'message',
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
--> statement-breakpoint
DO $$ DECLARE constraint_name name;
BEGIN
  SELECT conname INTO STRICT constraint_name FROM pg_constraint
  WHERE conrelid='email_outbox'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%batch_id%';
  EXECUTE format('ALTER TABLE email_outbox DROP CONSTRAINT %I',constraint_name);
END $$;
--> statement-breakpoint
ALTER TABLE email_outbox ADD CHECK (CASE WHEN kind='message' THEN batch_id IS NOT NULL WHEN kind IN ('invite','course') THEN true ELSE batch_id IS NULL END);
