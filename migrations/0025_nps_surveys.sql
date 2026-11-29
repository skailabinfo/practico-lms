CREATE UNIQUE INDEX course_meetings_id_assignment ON course_meetings(id,assignment_id);
--> statement-breakpoint
CREATE TABLE nps_surveys (
  id uuid PRIMARY KEY,
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  lesson_id uuid,
  meeting_id uuid,
  assignment_id uuid,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  question text NOT NULL CHECK (length(question) BETWEEN 1 AND 500),
  low_label text NOT NULL CHECK (length(low_label) BETWEEN 1 AND 80),
  high_label text NOT NULL CHECK (length(high_label) BETWEEN 1 AND 80),
  comment_mode text NOT NULL CHECK (comment_mode IN ('optional','required','off')),
  comment_prompt text NOT NULL CHECK (length(comment_prompt) BETWEEN 1 AND 240),
  named boolean NOT NULL DEFAULT false,
  is_open boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,course_id),
  CHECK (meeting_id IS NULL OR (lesson_id IS NULL AND assignment_id IS NOT NULL)),
  FOREIGN KEY (meeting_id,assignment_id) REFERENCES course_meetings(id,assignment_id) ON DELETE CASCADE,
  FOREIGN KEY (lesson_id,course_id) REFERENCES lessons(id,course_id) ON DELETE CASCADE,
  FOREIGN KEY (assignment_id,course_id) REFERENCES course_assignments(id,course_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX nps_surveys_course_lesson ON nps_surveys(course_id,lesson_id);
--> statement-breakpoint
CREATE TABLE nps_responses (
  survey_id uuid NOT NULL,
  course_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  teacher_id text REFERENCES "user"(id) ON DELETE SET NULL,
  display_name text,
  question text NOT NULL,
  score smallint NOT NULL CHECK (score BETWEEN 0 AND 10),
  comment text NOT NULL CHECK (length(comment) <= 4000),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (survey_id,student_id),
  FOREIGN KEY (survey_id,course_id) REFERENCES nps_surveys(id,course_id) ON DELETE CASCADE,
  FOREIGN KEY (assignment_id,course_id) REFERENCES course_assignments(id,course_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX nps_responses_teacher ON nps_responses(teacher_id,submitted_at DESC);
--> statement-breakpoint
CREATE INDEX nps_responses_assignment ON nps_responses(assignment_id);
