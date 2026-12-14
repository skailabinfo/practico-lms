import { fileDetail, type MaterialFile } from '../lib/program-files.ts';
import { courseFiles } from './program-files.ts';
import { inProgramOrder } from '../lib/program-order.ts';
import { calendarDay, courseCalendarPath, dayKey, meetingTime, workshopPath } from './calendar.ts';
import { testList, testStateLabel } from './course-tests.ts';
import { homeworkStatus, type HomeworkRow } from './homework.ts';
import { visibleLessonSections, type LessonView } from './lesson-views.ts';
import { learnerSurveys } from './nps.ts';
import type { LessonRow, StudentMeeting } from './student.ts';

export type LearnerLink = {kind:'workshop'|'homework'|'nps'|'test'|'file';id:string;key:string;title:string;href:string;detail:string;lessonId:string|null};
type LessonItem = LearnerLink | {kind:'material';key:LessonView};
type RootItem = LearnerLink | {kind:'lesson';key:string;lesson:LessonRow};
export type LearnerProgram = {root:RootItem[];sections:Map<string,LessonItem[]>};

export async function learnerProgram(user:string, course:{id:string;course_id:string;tests_enabled:boolean;program_order?:string[]}, lessons:LessonRow[], meetings:StudentMeeting[], homework:HomeworkRow[]):Promise<LearnerProgram> {
  const [surveys,tests,files]=await Promise.all([learnerSurveys(user,course.id),course.tests_enabled?testList(course.id,user):[],courseFiles(course.course_id)]);
  const base='/courses/'+course.id;
  const fileLink=(file:MaterialFile,lessonId:string|null):LearnerLink=>({kind:'file',id:file.id,key:'file:'+file.id,
    title:file.title,href:base+'/files/'+file.id,detail:fileDetail(file),lessonId});
  const links:LearnerLink[]=[
    ...files.map(file=>fileLink(file,null)),
    ...meetings.filter(m=>!m.personal).map(m=>({kind:'workshop' as const,id:m.id,key:'workshop:'+m.id,title:m.title,lessonId:m.lesson_id,
      href:m.lesson_id?workshopPath(course.id,m.id):courseCalendarPath(course.id,dayKey(m.starts_at,m.calendar_timezone).slice(0,7),{event:'meeting-'+m.id}),
      detail:calendarDay(m.starts_at,m.calendar_timezone)+' · '+meetingTime(m.starts_at,m.ends_at,m.calendar_timezone)})),
    ...homework.map(h=>({kind:'homework' as const,id:h.id,key:'homework:'+h.id,title:h.title,lessonId:h.lesson_id,
      href:base+'/homework/'+h.id,detail:h.status?homeworkStatus[h.status]:'К сдаче'})),
    ...surveys.map(s=>({kind:'nps' as const,id:s.id,key:'nps:'+s.id,title:s.title,lessonId:s.lesson_id ?? s.meeting_lesson_id,
      href:base+'/feedback/'+s.id,detail:s.score===null?'Оставить отзыв':'Отзыв отправлен'})),
    ...tests.map(t=>({kind:'test' as const,id:t.id,key:'test:'+t.id,title:t.title,lessonId:t.lesson_id,href:base+'/tests/'+t.id,detail:testStateLabel[t.state]})),
  ];
  const byLesson=Map.groupBy(links,l=>l.lessonId);
  const root:RootItem[]=[...lessons.map(lesson=>({kind:'lesson' as const,key:'lesson:'+lesson.id,lesson})),...byLesson.get(null) ?? []];
  const sections=new Map<string,LessonItem[]>();
  for (const lesson of lessons) {
    if (!lesson.is_open) continue;
    const files=lesson.resources.files ?? [];
    const builtIn=files.length && !lesson.materials.length ? [] : visibleLessonSections(lesson);
    const items:LessonItem[]=[
      ...builtIn.map(key=>({kind:'material' as const,key})),
      ...files.map(file=>fileLink(file,lesson.id)),
      ...byLesson.get(lesson.id) ?? [],
    ];
    sections.set(lesson.id,inProgramOrder(items,lesson.program_order,item=>item.key));
  }
  return {root:inProgramOrder(root,course.program_order ?? [],item=>item.key),sections};
}
