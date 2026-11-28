ALTER TABLE courses
  ADD COLUMN consultations_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN quizzes_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN notes_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN tests_enabled boolean NOT NULL DEFAULT true;
--> statement-breakpoint
ALTER TABLE course_assignments ADD COLUMN consultations_enabled boolean NOT NULL DEFAULT true;
--> statement-breakpoint
ALTER TABLE lessons
  ADD COLUMN notes_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN quizzes_enabled boolean NOT NULL DEFAULT true;
--> statement-breakpoint
CREATE TABLE course_managers (
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  teacher_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  PRIMARY KEY (course_id,teacher_id)
);
--> statement-breakpoint
CREATE INDEX course_managers_by_teacher ON course_managers(teacher_id,course_id);
