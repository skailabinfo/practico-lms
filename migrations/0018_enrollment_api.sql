CREATE TABLE enrollment_api_keys (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  consultation_limit integer NOT NULL DEFAULT 0 CHECK (consultation_limit BETWEEN 0 AND 999999),
  prefix text NOT NULL CHECK (prefix ~ '^plms_[A-Za-z0-9_-]{8}$'),
  secret_hash text NOT NULL UNIQUE CHECK (secret_hash ~ '^[a-f0-9]{64}$'),
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
--> statement-breakpoint
CREATE INDEX enrollment_api_keys_group_idx ON enrollment_api_keys(group_id);
--> statement-breakpoint
CREATE TABLE api_enrollments (
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  order_id text NOT NULL CHECK (char_length(order_id) BETWEEN 1 AND 128),
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  api_key_id uuid REFERENCES enrollment_api_keys(id) ON DELETE SET NULL,
  student_id text REFERENCES "user"(id) ON DELETE SET NULL,
  added boolean NOT NULL,
  course_available boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id,order_id)
);
--> statement-breakpoint
CREATE INDEX api_enrollments_student_idx ON api_enrollments(student_id);
