import type { APIRoute } from 'astro';
import { readNotes, readNotesFormat, renderNotes } from '@/server/notes.ts';
import { FieldError, field } from '@/server/validation.ts';

export const POST: APIRoute = async ({ request }) => {
  if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
    return Response.json({ error:'Ожидаются формат и текст конспекта.' }, { status:415 });
  }
  try {
    const form = await request.formData();
    const format = readNotesFormat(field(form,'notes_format'));
    const notes = readNotes(field(form,'notes'),format);
    return Response.json({ html:renderNotes(notes,format) });
  } catch (error) {
    if (error instanceof FieldError) return Response.json({ error:error.message }, { status:400 });
    throw error;
  }
};
