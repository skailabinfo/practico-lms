ALTER TABLE lesson_progress
  ADD COLUMN video_done boolean NOT NULL DEFAULT false,
  ADD COLUMN notes_done boolean NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE lesson_progress p
SET video_done = r.video_id IS NOT NULL, notes_done = btrim(r.notes) <> ''
FROM lessons l JOIN lesson_revisions r ON r.id=l.published_revision_id
WHERE p.lesson_id=l.id AND r.published_at<=p.completed_at AND jsonb_array_length(r.quiz)=0
  AND NOT EXISTS (SELECT 1 FROM quiz_attempts q WHERE (q.user_id,q.assignment_id,q.lesson_id)=(p.user_id,p.assignment_id,p.lesson_id));
