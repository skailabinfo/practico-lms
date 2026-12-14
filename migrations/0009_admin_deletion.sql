ALTER TABLE group_memberships
  DROP CONSTRAINT group_memberships_group_id_fkey,
  ADD CONSTRAINT group_memberships_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
  DROP CONSTRAINT group_memberships_user_id_fkey,
  ADD CONSTRAINT group_memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE lessons
  DROP CONSTRAINT lessons_course_id_fkey,
  ADD CONSTRAINT lessons_course_id_fkey FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE lesson_revisions
  DROP CONSTRAINT lesson_revisions_lesson_id_fkey,
  ADD CONSTRAINT lesson_revisions_lesson_id_fkey FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE course_assignments
  DROP CONSTRAINT course_assignments_course_id_fkey,
  ADD CONSTRAINT course_assignments_course_id_fkey FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
  DROP CONSTRAINT course_assignments_group_id_fkey,
  ADD CONSTRAINT course_assignments_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE lesson_releases
  DROP CONSTRAINT lesson_releases_assignment_id_course_id_fkey,
  ADD CONSTRAINT lesson_releases_assignment_id_course_id_fkey FOREIGN KEY (assignment_id,course_id) REFERENCES course_assignments(id,course_id) ON DELETE CASCADE,
  DROP CONSTRAINT lesson_releases_lesson_id_course_id_fkey,
  ADD CONSTRAINT lesson_releases_lesson_id_course_id_fkey FOREIGN KEY (lesson_id,course_id) REFERENCES lessons(id,course_id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE lesson_progress
  DROP CONSTRAINT lesson_progress_assignment_id_course_id_fkey,
  ADD CONSTRAINT lesson_progress_assignment_id_course_id_fkey FOREIGN KEY (assignment_id,course_id) REFERENCES course_assignments(id,course_id) ON DELETE CASCADE,
  DROP CONSTRAINT lesson_progress_lesson_id_course_id_fkey,
  ADD CONSTRAINT lesson_progress_lesson_id_course_id_fkey FOREIGN KEY (lesson_id,course_id) REFERENCES lessons(id,course_id) ON DELETE CASCADE,
  DROP CONSTRAINT lesson_progress_user_id_fkey,
  ADD CONSTRAINT lesson_progress_user_id_fkey FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE quiz_attempts
  DROP CONSTRAINT quiz_attempts_assignment_id_course_id_fkey,
  ADD CONSTRAINT quiz_attempts_assignment_id_course_id_fkey FOREIGN KEY (assignment_id,course_id) REFERENCES course_assignments(id,course_id) ON DELETE CASCADE,
  DROP CONSTRAINT quiz_attempts_lesson_id_course_id_fkey,
  ADD CONSTRAINT quiz_attempts_lesson_id_course_id_fkey FOREIGN KEY (lesson_id,course_id) REFERENCES lessons(id,course_id) ON DELETE CASCADE,
  DROP CONSTRAINT quiz_attempts_user_id_fkey,
  ADD CONSTRAINT quiz_attempts_user_id_fkey FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE invitations
  DROP CONSTRAINT invitations_user_id_fkey,
  ADD CONSTRAINT invitations_user_id_fkey FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
  DROP CONSTRAINT invitations_assignment_id_fkey,
  ADD CONSTRAINT invitations_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES course_assignments(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE email_outbox
  DROP CONSTRAINT email_outbox_user_id_fkey,
  ADD CONSTRAINT email_outbox_user_id_fkey FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
  DROP CONSTRAINT email_outbox_assignment_id_fkey,
  ADD CONSTRAINT email_outbox_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES course_assignments(id) ON DELETE CASCADE,
  DROP CONSTRAINT email_outbox_invitation_id_fkey,
  ADD CONSTRAINT email_outbox_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES invitations(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE course_meetings
  DROP CONSTRAINT course_meetings_assignment_id_fkey,
  ADD CONSTRAINT course_meetings_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES course_assignments(id) ON DELETE CASCADE,
  DROP CONSTRAINT course_meetings_lesson_id_lesson_course_id_fkey,
  ADD CONSTRAINT course_meetings_lesson_id_lesson_course_id_fkey FOREIGN KEY (lesson_id,lesson_course_id) REFERENCES lessons(id,course_id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE consultation_slots
  DROP CONSTRAINT consultation_slots_group_id_fkey,
  ADD CONSTRAINT consultation_slots_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE consultation_bookings
  DROP CONSTRAINT consultation_bookings_slot_id_group_id_fkey,
  ADD CONSTRAINT consultation_bookings_slot_id_group_id_fkey FOREIGN KEY (slot_id,group_id) REFERENCES consultation_slots(id,group_id) ON DELETE CASCADE,
  DROP CONSTRAINT consultation_bookings_group_id_user_id_fkey,
  ADD CONSTRAINT consultation_bookings_group_id_user_id_fkey FOREIGN KEY (group_id,user_id) REFERENCES group_memberships(group_id,user_id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE lessons
  DROP CONSTRAINT lessons_course_id_position_key,
  ADD UNIQUE (course_id,position) DEFERRABLE INITIALLY IMMEDIATE;
