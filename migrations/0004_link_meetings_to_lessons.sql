ALTER TABLE course_meetings
  ADD COLUMN lesson_id uuid,
  ADD COLUMN lesson_course_id uuid,
  ADD CHECK ((lesson_id IS NULL) = (lesson_course_id IS NULL)),
  ADD FOREIGN KEY (lesson_id, lesson_course_id) REFERENCES lessons(id, course_id),
  ADD FOREIGN KEY (assignment_id, lesson_course_id) REFERENCES course_assignments(id, course_id);
