CREATE TABLE consultation_google_client (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  client_id text NOT NULL,
  sealed_secret text NOT NULL
);
--> statement-breakpoint
CREATE TABLE consultation_google_calendars (
  host_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  sealed_refresh_token text NOT NULL,
  needs_reconnect boolean NOT NULL DEFAULT false
);
