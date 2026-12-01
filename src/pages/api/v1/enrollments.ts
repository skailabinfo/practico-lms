import type { APIRoute } from 'astro';
import { enrollOrder, EnrollmentError, enrollmentInput, findEnrollmentKey } from '@/server/enrollment-api.ts';
import { readLimitedBody } from '@/server/forms.ts';

function failure(status:number,code:string,message:string,headers?:HeadersInit) {
  return Response.json({error:{code,message}},{status,headers});
}

export const POST:APIRoute = async ({request})=>{
  try {
    const key = await findEnrollmentKey(request.headers.get('authorization'));
    if (request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json') {
      return failure(415,'unsupported_media_type','Используйте Content-Type application/json.');
    }
    const bytes = await readLimitedBody(request,16*1024,()=>new EnrollmentError(413,'payload_too_large','Размер запроса должен быть до 16 КБ.'));
    let data:unknown;
    try {
      data = JSON.parse(bytes.toString('utf8'));
    } catch {
      return failure(400,'invalid_json','Передайте корректный объект JSON.');
    }
    const enrolled = await enrollOrder(key,enrollmentInput(data));
    const created = enrolled.status==='enrolled' || enrolled.status==='profile_created';
    return Response.json(enrolled,{status:created && !enrolled.replayed ? 201 : 200});
  } catch(error) {
    if (error instanceof EnrollmentError) {
      return failure(error.status,error.code,error.message,error.status===401 ? {'WWW-Authenticate':'Bearer'} : undefined);
    }
    console.error('enrollment_api_failed',error instanceof Error ? error.name : 'unknown');
    return failure(500,'internal_error','Не удалось обработать запрос. Повторите его с тем же orderId.');
  }
};

export const ALL:APIRoute = ()=>failure(405,'method_not_allowed','Используйте метод POST.',{Allow:'POST'});
