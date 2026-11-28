ALTER TABLE "user" ADD COLUMN theme_preferences jsonb NOT NULL DEFAULT '{}'
  CHECK (jsonb_typeof(theme_preferences)='object');
