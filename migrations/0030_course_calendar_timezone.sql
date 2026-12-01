ALTER TABLE course_assignments ADD COLUMN calendar_timezone text NOT NULL DEFAULT 'Europe/Moscow';
--> statement-breakpoint
UPDATE course_assignments a SET calendar_timezone=g.timezone
FROM groups g WHERE a.group_id=g.id AND g.timezone<>'Europe/Moscow'
AND EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name=g.timezone);
