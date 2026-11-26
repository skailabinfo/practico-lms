ALTER TABLE group_memberships ADD COLUMN consultation_limit integer NOT NULL DEFAULT 0 CHECK (consultation_limit >= 0);
--> statement-breakpoint
CREATE TABLE consultation_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES groups(id),
  host_id text NOT NULL REFERENCES "user"(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at>starts_at),
  zoom_url text,
  closed_at timestamptz,
  UNIQUE (id,group_id)
);
--> statement-breakpoint
CREATE INDEX consultation_schedule_idx ON consultation_slots(group_id, starts_at);
--> statement-breakpoint
CREATE TABLE consultation_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id uuid NOT NULL,
  group_id uuid NOT NULL,
  user_id text NOT NULL,
  request_id uuid NOT NULL,
  booked_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  FOREIGN KEY (slot_id,group_id) REFERENCES consultation_slots(id,group_id),
  FOREIGN KEY (group_id,user_id) REFERENCES group_memberships(group_id,user_id),
  UNIQUE(user_id,request_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX consultation_one_booking ON consultation_bookings(slot_id) WHERE cancelled_at IS NULL;
--> statement-breakpoint
CREATE INDEX consultation_history_idx ON consultation_bookings(group_id,user_id);
