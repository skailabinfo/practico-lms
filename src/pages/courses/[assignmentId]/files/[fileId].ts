import type { APIRoute } from 'astro';
import { inaccessible } from '@/server/http.ts';
import { fileDownload } from '@/server/program-files.ts';
import { studentProgramFile } from '@/server/student.ts';
import { isUuid } from '@/server/validation.ts';

export const GET:APIRoute=async ({params,locals})=>{
  const {assignmentId,fileId}=params;
  if (!locals.user || !isUuid(assignmentId) || !isUuid(fileId)) return inaccessible();
  const file=await studentProgramFile(locals.user.id,assignmentId,fileId);
  return file ? fileDownload(file) : inaccessible();
};
