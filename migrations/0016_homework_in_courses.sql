ALTER TABLE courses ADD COLUMN homework_enabled boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE course_assignments ADD COLUMN homework_enabled boolean;
--> statement-breakpoint
UPDATE course_assignments a SET homework_enabled=true
  WHERE EXISTS (SELECT 1 FROM homework_tasks t WHERE t.assignment_id=a.id);
--> statement-breakpoint
ALTER TABLE homework_tasks
  ADD COLUMN course_id uuid REFERENCES courses(id) ON DELETE CASCADE,
  ADD COLUMN lesson_id uuid,
  ALTER COLUMN assignment_id DROP NOT NULL;
--> statement-breakpoint
UPDATE homework_tasks t SET course_id=a.course_id FROM course_assignments a WHERE t.assignment_id=a.id;
--> statement-breakpoint
ALTER TABLE homework_tasks
  ALTER COLUMN course_id SET NOT NULL,
  DROP CONSTRAINT homework_tasks_assignment_id_fkey,
  ADD FOREIGN KEY (assignment_id,course_id) REFERENCES course_assignments(id,course_id) ON DELETE CASCADE,
  ADD FOREIGN KEY (lesson_id,course_id) REFERENCES lessons(id,course_id) ON DELETE SET NULL (lesson_id);
--> statement-breakpoint
CREATE INDEX homework_course_tasks ON homework_tasks(course_id,assignment_id,created_at);
--> statement-breakpoint
ALTER TABLE homework_submissions ADD COLUMN assignment_id uuid REFERENCES course_assignments(id) ON DELETE CASCADE;
--> statement-breakpoint
UPDATE homework_submissions s SET assignment_id=t.assignment_id FROM homework_tasks t WHERE s.task_id=t.id;
--> statement-breakpoint
ALTER TABLE homework_submissions
  ALTER COLUMN assignment_id SET NOT NULL,
  DROP CONSTRAINT homework_submissions_task_id_student_id_attempt_key,
  ADD UNIQUE (task_id,assignment_id,student_id,attempt);
--> statement-breakpoint
CREATE INDEX homework_work_by_assignment ON homework_submissions(assignment_id,status);
