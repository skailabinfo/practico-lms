ALTER TABLE lesson_drafts DROP CONSTRAINT lesson_drafts_markdown_check;
--> statement-breakpoint
ALTER TABLE lesson_drafts RENAME COLUMN markdown TO notes;
--> statement-breakpoint
ALTER TABLE lesson_revisions RENAME COLUMN markdown TO notes;
--> statement-breakpoint
ALTER TABLE lesson_drafts
  ADD COLUMN notes_format text NOT NULL DEFAULT 'markdown' CHECK (notes_format IN ('markdown','html')),
  ADD CHECK (length(notes) <= CASE WHEN notes_format='html' THEN 160000 ELSE 40000 END);
--> statement-breakpoint
ALTER TABLE lesson_revisions
  ADD COLUMN notes_format text NOT NULL DEFAULT 'markdown' CHECK (notes_format IN ('markdown','html')),
  ADD CHECK (length(notes) <= CASE WHEN notes_format='html' THEN 160000 ELSE 40000 END);
