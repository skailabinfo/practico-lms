ALTER TABLE quiz_attempts
  ADD COLUMN needs_review boolean NOT NULL DEFAULT false,
  ADD COLUMN manual_marks jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN reviewer_id text REFERENCES "user"(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE test_attempts
  ADD COLUMN needs_review boolean NOT NULL DEFAULT false,
  ADD COLUMN manual_marks jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN reviewer_id text REFERENCES "user"(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX quiz_attempt_review_queue ON quiz_attempts(assignment_id,submitted_at) WHERE needs_review;
--> statement-breakpoint
CREATE INDEX test_attempt_review_queue ON test_attempts(test_id,submitted_at) WHERE needs_review;
--> statement-breakpoint
CREATE VIEW written_attempts AS
 SELECT 'quiz'::text AS kind,q.id,q.assignment_id,q.user_id AS student_id,r.title,r.quiz,q.answers,q.manual_marks,q.score,q.maximum,q.needs_review,q.submitted_at,q.reviewed_at
 FROM quiz_attempts q JOIN lesson_revisions r ON r.id=q.revision_id WHERE q.needs_review OR q.reviewed_at IS NOT NULL
 UNION ALL
 SELECT 'test',q.id,t.assignment_id,q.student_id,r.title,r.quiz,q.answers,q.manual_marks,q.score,q.maximum,q.needs_review,q.submitted_at,q.reviewed_at
 FROM test_attempts q JOIN test_revisions r ON r.id=q.revision_id JOIN course_tests t ON t.id=q.test_id WHERE q.needs_review OR q.reviewed_at IS NOT NULL;
