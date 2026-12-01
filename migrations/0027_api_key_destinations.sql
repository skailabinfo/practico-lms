ALTER TABLE course_assignments ADD UNIQUE (id, group_id);
--> statement-breakpoint
ALTER TABLE enrollment_api_keys
  ALTER COLUMN group_id DROP NOT NULL,
  ADD COLUMN assignment_id uuid,
  ADD CHECK (group_id IS NOT NULL OR (assignment_id IS NULL AND consultation_limit = 0)),
  ADD FOREIGN KEY (assignment_id, group_id) REFERENCES course_assignments(id, group_id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE api_enrollments
  DROP CONSTRAINT api_enrollments_pkey,
  ALTER COLUMN group_id DROP NOT NULL,
  ADD COLUMN assignment_id uuid,
  ADD CHECK (group_id IS NOT NULL OR assignment_id IS NULL),
  ADD FOREIGN KEY (assignment_id, group_id) REFERENCES course_assignments(id, group_id) ON DELETE CASCADE;
--> statement-breakpoint
CREATE UNIQUE INDEX api_enrollments_group_order ON api_enrollments(group_id, order_id)
  WHERE group_id IS NOT NULL AND assignment_id IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX api_enrollments_course_order ON api_enrollments(assignment_id, order_id)
  WHERE assignment_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX api_enrollments_profile_order ON api_enrollments(order_id)
  WHERE group_id IS NULL;
--> statement-breakpoint
ALTER TABLE group_memberships ADD COLUMN all_courses boolean NOT NULL DEFAULT true;
--> statement-breakpoint
CREATE TABLE member_course_grants (
  group_id uuid NOT NULL,
  user_id text NOT NULL,
  assignment_id uuid NOT NULL,
  PRIMARY KEY (group_id, user_id, assignment_id),
  FOREIGN KEY (group_id, user_id) REFERENCES group_memberships(group_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (assignment_id, group_id) REFERENCES course_assignments(id, group_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE FUNCTION membership_includes_assignment(group_memberships, uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT ($1).all_courses OR EXISTS (
    SELECT FROM member_course_grants grant_row
    WHERE grant_row.group_id=($1).group_id AND grant_row.user_id=($1).user_id AND grant_row.assignment_id=$2
  );
$$;
