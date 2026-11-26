import type { APIRoute } from 'astro';
import { db } from '@/server/db.ts';

export const GET: APIRoute = async () => {
  try {
    await db.query('SELECT 1 FROM course_assignments LIMIT 1');
    return Response.json({ status:'ok' });
  } catch {
    return Response.json({ status:'unavailable' }, { status:503 });
  }
};
