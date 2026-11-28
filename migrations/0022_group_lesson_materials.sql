ALTER TABLE course_assignments
  ADD COLUMN notes_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN quizzes_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN material_access_version integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE group_lesson_materials (
  assignment_id uuid NOT NULL,
  lesson_id uuid NOT NULL,
  course_id uuid NOT NULL,
  notes_enabled boolean,
  quizzes_enabled boolean,
  PRIMARY KEY (assignment_id,lesson_id),
  FOREIGN KEY (assignment_id,course_id) REFERENCES course_assignments(id,course_id) ON DELETE CASCADE,
  FOREIGN KEY (lesson_id,course_id) REFERENCES lessons(id,course_id) ON DELETE CASCADE,
  CHECK (notes_enabled IS NOT NULL OR quizzes_enabled IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX group_lesson_materials_by_lesson ON group_lesson_materials(lesson_id,course_id);
