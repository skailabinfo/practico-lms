ALTER TABLE lesson_drafts ADD COLUMN resources jsonb NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE lesson_revisions ADD COLUMN resources jsonb NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE lesson_progress ADD COLUMN files_done boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE program_files (
  id uuid PRIMARY KEY,
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  lesson_id uuid,
  name text NOT NULL,
  title text NOT NULL,
  contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 10485760),
  FOREIGN KEY (lesson_id,course_id) REFERENCES lessons(id,course_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX program_files_course_idx ON program_files(course_id,lesson_id);
