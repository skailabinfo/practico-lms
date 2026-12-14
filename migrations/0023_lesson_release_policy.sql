ALTER TABLE courses
  ADD COLUMN release_mode text NOT NULL DEFAULT 'all' CHECK (release_mode IN ('all','scheduled','manual')),
  ADD COLUMN release_version integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE course_assignments
  ADD COLUMN release_mode text CHECK (release_mode IN ('all','scheduled','manual')),
  ADD COLUMN release_version integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE lessons
  ADD COLUMN opens_at timestamptz,
  ADD COLUMN manually_open boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE lesson_releases
  ALTER COLUMN opens_at DROP NOT NULL,
  ADD COLUMN manually_open boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE VIEW lesson_release_access AS
SELECT assignment_id,lesson_id,mode,
  CASE WHEN mode='scheduled' THEN opens_at END AS opens_at,
  CASE mode WHEN 'scheduled' THEN COALESCE(opens_at<=CURRENT_TIMESTAMP,false)
            WHEN 'manual' THEN manually_open ELSE true END AS is_open
FROM (
  SELECT a.id AS assignment_id,l.id AS lesson_id,COALESCE(a.release_mode,c.release_mode) AS mode,
    CASE WHEN a.release_mode IS NULL THEN l.opens_at ELSE gr.opens_at END AS opens_at,
    CASE WHEN a.release_mode IS NULL THEN l.manually_open ELSE COALESCE(gr.manually_open,false) END AS manually_open
  FROM course_assignments a JOIN courses c ON c.id=a.course_id JOIN lessons l ON l.course_id=c.id
  LEFT JOIN lesson_releases gr ON gr.assignment_id=a.id AND gr.lesson_id=l.id
) rules;
