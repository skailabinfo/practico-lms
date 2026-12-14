CREATE TABLE lesson_drafts (
  lesson_id uuid PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
  edit_token uuid NOT NULL DEFAULT gen_random_uuid(),
  title text NOT NULL DEFAULT '' CHECK (length(title) <= 160),
  video_url text NOT NULL DEFAULT '' CHECK (length(video_url) <= 600),
  markdown text NOT NULL DEFAULT '' CHECK (length(markdown) <= 40000),
  quiz jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(quiz) = 'array'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
