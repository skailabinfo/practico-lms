CREATE TABLE course_meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES course_assignments(id),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  zoom_url text CHECK (length(zoom_url) <= 1000),
  cancelled_at timestamptz
);
--> statement-breakpoint
CREATE INDEX course_meetings_assignment_date_idx ON course_meetings(assignment_id, starts_at, id);
