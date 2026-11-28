export const lessonSections = ['video','notes','quiz'] as const;
export type LessonView = typeof lessonSections[number];

export function lessonViews(materials: { videoId: string | null; notes: string; hasQuiz: boolean }, requested: string | null) {
  const views = [
    ...(materials.videoId ? ['video' as const] : []),
    ...(materials.notes.trim() ? ['notes' as const] : []),
    ...(materials.hasQuiz ? ['quiz' as const] : []),
  ];
  return { views, selected: lessonSections.find(view => view === requested) ?? views[0] ?? lessonSections[0] };
}

export function visibleLessonSections(lesson: {notes_enabled:boolean; quizzes_enabled:boolean}) {
  return lessonSections.filter(section => (section!=='notes' || lesson.notes_enabled) && (section!=='quiz' || lesson.quizzes_enabled));
}

export const materialLabels: Record<LessonView,string> = { video:'Видео', notes:'Конспект', quiz:'Квиз' };
