CREATE TABLE platform_appearance (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  config jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(config)='object'),
  revision uuid NOT NULL DEFAULT gen_random_uuid()
);
--> statement-breakpoint
INSERT INTO platform_appearance DEFAULT VALUES;
--> statement-breakpoint
CREATE TABLE course_appearance (
  course_id uuid PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  config jsonb NOT NULL CHECK (jsonb_typeof(config)='object'),
  revision uuid NOT NULL DEFAULT gen_random_uuid()
);
--> statement-breakpoint
CREATE TABLE appearance_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid REFERENCES courses(id) ON DELETE CASCADE,
  slot text NOT NULL CHECK (slot IN ('logo','favicon','login','cover') AND (course_id IS NULL OR slot='cover')),
  mime_type text NOT NULL CHECK (mime_type IN ('image/png','image/jpeg','image/webp')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 5242880),
  UNIQUE NULLS NOT DISTINCT (course_id,slot)
);
