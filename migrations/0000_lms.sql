CREATE TABLE "user" (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email))),
  "emailVerified" boolean NOT NULL DEFAULT false,
  image text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  role text NOT NULL DEFAULT 'student' CHECK (role IN ('admin', 'student')),
  activated_at timestamptz
);
--> statement-breakpoint
CREATE TABLE session (
  id text PRIMARY KEY,
  "expiresAt" timestamptz NOT NULL,
  token text NOT NULL UNIQUE,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "ipAddress" text,
  "userAgent" text,
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX session_user_idx ON session("userId");
--> statement-breakpoint
CREATE TABLE account (
  id text PRIMARY KEY,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  scope text,
  password text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("providerId", "accountId")
);
--> statement-breakpoint
CREATE INDEX account_user_idx ON account("userId");
--> statement-breakpoint
CREATE TABLE verification (
  id text PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX verification_identifier_idx ON verification(identifier);
--> statement-breakpoint
CREATE TABLE groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  timezone text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE group_memberships (
  group_id uuid NOT NULL REFERENCES groups(id),
  user_id text NOT NULL REFERENCES "user"(id),
  grant_id uuid NOT NULL DEFAULT gen_random_uuid(),
  added_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY (group_id, user_id)
);
--> statement-breakpoint
CREATE INDEX memberships_user_idx ON group_memberships(user_id) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE TABLE courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(btrim(title)) > 0),
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES courses(id),
  position integer NOT NULL CHECK (position > 0),
  published_revision_id uuid,
  UNIQUE (course_id, position),
  UNIQUE (id, course_id)
);
--> statement-breakpoint
CREATE TABLE lesson_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id uuid NOT NULL REFERENCES lessons(id),
  version integer NOT NULL CHECK (version > 0),
  title text NOT NULL CHECK (length(btrim(title)) > 0),
  video_id text,
  markdown text NOT NULL DEFAULT '',
  quiz jsonb NOT NULL DEFAULT '[]',
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lesson_id, version),
  UNIQUE (id, lesson_id)
);
--> statement-breakpoint
ALTER TABLE lessons ADD FOREIGN KEY (published_revision_id, id) REFERENCES lesson_revisions(id, lesson_id);
--> statement-breakpoint
CREATE TABLE course_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES groups(id),
  course_id uuid NOT NULL REFERENCES courses(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, course_id),
  UNIQUE (id, course_id)
);
--> statement-breakpoint
CREATE TABLE lesson_releases (
  assignment_id uuid NOT NULL,
  lesson_id uuid NOT NULL,
  course_id uuid NOT NULL,
  opens_at timestamptz NOT NULL,
  FOREIGN KEY (assignment_id, course_id) REFERENCES course_assignments(id, course_id),
  FOREIGN KEY (lesson_id, course_id) REFERENCES lessons(id, course_id),
  PRIMARY KEY (assignment_id, lesson_id)
);
--> statement-breakpoint
CREATE TABLE lesson_progress (
  user_id text NOT NULL REFERENCES "user"(id),
  assignment_id uuid NOT NULL,
  lesson_id uuid NOT NULL,
  course_id uuid NOT NULL,
  visited_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY (assignment_id, course_id) REFERENCES course_assignments(id, course_id),
  FOREIGN KEY (lesson_id, course_id) REFERENCES lessons(id, course_id),
  PRIMARY KEY (user_id, assignment_id, lesson_id)
);
--> statement-breakpoint
CREATE INDEX progress_assignment_idx ON lesson_progress(assignment_id, user_id);
--> statement-breakpoint
CREATE TABLE quiz_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL,
  user_id text NOT NULL REFERENCES "user"(id),
  assignment_id uuid NOT NULL,
  lesson_id uuid NOT NULL,
  course_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  answers jsonb NOT NULL,
  score integer NOT NULL,
  maximum integer NOT NULL CHECK (maximum > 0 AND score BETWEEN 0 AND maximum),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (assignment_id, course_id) REFERENCES course_assignments(id, course_id),
  FOREIGN KEY (lesson_id, course_id) REFERENCES lessons(id, course_id),
  FOREIGN KEY (revision_id, lesson_id) REFERENCES lesson_revisions(id, lesson_id),
  UNIQUE (user_id, assignment_id, lesson_id, submission_id)
);
--> statement-breakpoint
CREATE INDEX attempts_assignment_idx ON quiz_attempts(assignment_id, user_id, submitted_at DESC);
--> statement-breakpoint
CREATE TABLE invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES "user"(id),
  assignment_id uuid NOT NULL REFERENCES course_assignments(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX invitation_one_active_idx ON invitations(user_id) WHERE used_at IS NULL AND revoked_at IS NULL;
--> statement-breakpoint
CREATE TABLE email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('invite', 'course')),
  user_id text NOT NULL REFERENCES "user"(id),
  assignment_id uuid NOT NULL REFERENCES course_assignments(id),
  invitation_id uuid REFERENCES invitations(id),
  sealed_token text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'failed', 'sent', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  due_at timestamptz NOT NULL DEFAULT now(),
  leased_until timestamptz,
  lease_id uuid,
  error_code text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX email_ready_idx ON email_outbox(due_at) WHERE status IN ('queued','failed','sending');
--> statement-breakpoint
CREATE INDEX email_assignment_idx ON email_outbox(assignment_id,user_id,created_at DESC);
--> statement-breakpoint
CREATE TABLE action_limits (
  key text PRIMARY KEY,
  hits integer NOT NULL,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX action_limits_expiry_idx ON action_limits(expires_at);
