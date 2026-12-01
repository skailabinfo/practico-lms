import type { APIRoute } from 'astro';
import { db } from '@/server/db.ts';
import { inaccessible } from '@/server/http.ts';
import { fileDownload } from '@/server/program-files.ts';
import { isUuid } from '@/server/validation.ts';

export const GET:APIRoute=async ({params})=>{
  const {courseId,fileId}=params;
  if (!isUuid(courseId) || !isUuid(fileId)) return inaccessible();
  const {rows:[file]}=await db.query<{name:string;contents:Buffer}>(
    'SELECT name,contents FROM program_files WHERE id=$1 AND course_id=$2',[fileId,courseId]);
  return file ? fileDownload(file) : inaccessible();
};
