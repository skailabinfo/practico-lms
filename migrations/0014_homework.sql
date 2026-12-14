ALTER TABLE "user" DROP CONSTRAINT user_role_check,
  ADD CHECK (role IN ('admin','editor','student','teacher'));
--> statement-breakpoint
CREATE TABLE teaching_assignments (
  teacher_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  assignment_id uuid NOT NULL REFERENCES course_assignments(id) ON DELETE CASCADE,
  PRIMARY KEY (teacher_id,assignment_id)
);
--> statement-breakpoint
CREATE TABLE homework_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES course_assignments(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  instructions text NOT NULL CHECK (length(instructions) BETWEEN 1 AND 16000),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX homework_tasks_course ON homework_tasks(assignment_id,created_at);
--> statement-breakpoint
CREATE TABLE homework_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES homework_tasks(id) ON DELETE CASCADE,
  student_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  attempt integer NOT NULL CHECK (attempt > 0),
  answer text NOT NULL,
  work_url text NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','revision','accepted')),
  feedback text NOT NULL DEFAULT '',
  reviewer_id text REFERENCES "user"(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  UNIQUE(task_id,student_id,attempt)
);
--> statement-breakpoint
CREATE TABLE homework_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES homework_submissions(id) ON DELETE CASCADE,
  name text NOT NULL,
  contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 10485760)
);
--> statement-breakpoint
CREATE INDEX homework_files_submission ON homework_files(submission_id);
