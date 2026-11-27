CREATE TABLE teacher_feedback (
  id uuid PRIMARY KEY,
  assignment_id uuid NOT NULL REFERENCES course_assignments(id) ON DELETE CASCADE,
  student_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  teacher_id text REFERENCES "user"(id) ON DELETE SET NULL,
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 160),
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 8000),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX teacher_feedback_inbox ON teacher_feedback(assignment_id,student_id,created_at DESC);
--> statement-breakpoint
CREATE TABLE course_tests (
  id uuid PRIMARY KEY,
  assignment_id uuid NOT NULL REFERENCES course_assignments(id) ON DELETE CASCADE,
  edit_token uuid NOT NULL DEFAULT gen_random_uuid(),
  draft jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  published_revision_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX course_tests_assignment ON course_tests(assignment_id);
--> statement-breakpoint
CREATE TABLE test_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id uuid NOT NULL REFERENCES course_tests(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  introduction text NOT NULL,
  quiz jsonb NOT NULL CHECK (jsonb_typeof(quiz) = 'array' AND jsonb_array_length(quiz) > 0),
  pass_percent integer NOT NULL CHECK (pass_percent BETWEEN 0 AND 100),
  attempt_limit integer CHECK (attempt_limit BETWEEN 1 AND 100),
  shuffle boolean NOT NULL,
  show_answers boolean NOT NULL,
  opens_at timestamptz,
  closes_at timestamptz,
  CHECK (opens_at IS NULL OR closes_at IS NULL OR closes_at > opens_at),
  UNIQUE(test_id,version),
  UNIQUE(id,test_id)
);
--> statement-breakpoint
ALTER TABLE course_tests ADD FOREIGN KEY (published_revision_id,id) REFERENCES test_revisions(id,test_id);
--> statement-breakpoint
CREATE TABLE test_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL,
  test_id uuid NOT NULL REFERENCES course_tests(id) ON DELETE CASCADE,
  student_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  revision_id uuid NOT NULL,
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  score integer NOT NULL,
  maximum integer NOT NULL CHECK (maximum > 0 AND score BETWEEN 0 AND maximum),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (revision_id,test_id) REFERENCES test_revisions(id,test_id) ON DELETE CASCADE,
  UNIQUE(test_id,student_id,submission_id)
);
--> statement-breakpoint
CREATE INDEX test_attempts_version ON test_attempts(test_id,student_id,revision_id,submitted_at DESC);
