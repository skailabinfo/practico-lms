import type { LessonResources } from '../lib/program-files.ts';
import { inProgramOrder } from '../lib/program-order.ts';
export const lessonSections = ['video','notes','quiz'] as const;
export type LessonView = typeof lessonSections[number];

export function lessonViews(materials: { videoId: string | null; notes: string; hasQuiz: boolean }, requested: string | null, sections:readonly LessonView[]=lessonSections) {
  const available={video:materials.videoId,notes:materials.notes.trim(),quiz:materials.hasQuiz};
  const views=sections.filter(view=>available[view]);
  return {views,selected:sections.find(view=>view===requested) ?? views[0] ?? sections[0] ?? 'video'};
}

export function visibleLessonSections(lesson: {notes_enabled:boolean; quizzes_enabled:boolean;program_order?:string[]}) {
  const visible=lessonSections.filter(section => (section!=='notes' || lesson.notes_enabled) && (section!=='quiz' || lesson.quizzes_enabled));
  return inProgramOrder(visible,lesson.program_order ?? [],key=>key);
}

export const materialLabels: Record<LessonView,string> = { video:'Видео', notes:'Конспект', quiz:'Квиз' };

export function materialTitle(resources:LessonResources,view:LessonView,fallback=materialLabels[view]) {
  return resources.titles?.[view] || fallback;
}
