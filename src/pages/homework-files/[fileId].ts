import type { APIRoute } from 'astro';
import { homeworkFile } from '@/server/homework.ts';
import { inaccessible } from '@/server/http.ts';
import { isUuid } from '@/server/validation.ts';

export const GET:APIRoute = async ({locals,params}) => {
  const user=locals.user;
  if (!user || (user.role!=='teacher' && user.role!=='student') || !isUuid(params.fileId)) return inaccessible();
  const file=await homeworkFile(user.id,user.role,params.fileId);
  if (!file) return inaccessible();
  const name=encodeURIComponent(file.name).replace(/['()*]/g,char=>'%'+char.charCodeAt(0).toString(16));
  return new Response(new Uint8Array(file.contents),{headers:{
    'Content-Type':'application/octet-stream',
    'Content-Disposition':"attachment; filename=\"homework\"; filename*=UTF-8''"+name,
    'Content-Security-Policy':"sandbox; default-src 'none'",
  }});
};
