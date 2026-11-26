export function lessonViews(materials: { videoId: string | null; notes: string; hasQuiz: boolean }, requested: string | null) {
  const views = [
    ...(materials.videoId ? ['video' as const] : []),
    ...(materials.notes.trim() ? ['notes' as const] : []),
    ...(materials.hasQuiz ? ['quiz' as const] : []),
  ];
  return { views, selected: views.find(view => view === requested) ?? views[0] };
}

export type LessonView = 'video' | 'notes' | 'quiz';
export const materialLabels: Record<LessonView,string> = { video:'Видео', notes:'Конспект', quiz:'Квиз' };
