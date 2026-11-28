ALTER TABLE course_meetings
  ADD COLUMN teacher_id text REFERENCES "user"(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX course_meetings_teacher_date_idx
  ON course_meetings(teacher_id, starts_at, id) WHERE teacher_id IS NOT NULL;
