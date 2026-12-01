ALTER TABLE courses ADD COLUMN program_order text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE lessons ADD COLUMN program_order text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE nps_surveys ADD COLUMN lesson_batch_id uuid;
--> statement-breakpoint
CREATE INDEX nps_lesson_batch ON nps_surveys(lesson_batch_id) WHERE lesson_batch_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE course_tests
  ADD COLUMN lesson_id uuid,
  ADD COLUMN lesson_course_id uuid,
  ADD CHECK ((lesson_id IS NULL) = (lesson_course_id IS NULL)),
  ADD FOREIGN KEY (lesson_id,lesson_course_id) REFERENCES lessons(id,course_id) ON DELETE CASCADE,
  ADD FOREIGN KEY (assignment_id,lesson_course_id) REFERENCES course_assignments(id,course_id) ON DELETE CASCADE;
