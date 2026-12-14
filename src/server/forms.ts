import { Buffer } from 'node:buffer';
import { FieldError } from './validation.ts';

export async function readLimitedBody(request: Request,maxBytes: number,tooLarge: () => Error) {
  if (Number(request.headers.get('content-length')) > maxBytes) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

export async function readLimitedForm(request: Request,maxBytes: number,sizeMessage: string) {
  if (!request.body) throw new FieldError('Заполните форму.');
  const bytes = await readLimitedBody(request,maxBytes,()=>new FieldError(sizeMessage));
  try {
    const body = new Response(bytes,{headers:{'content-type':request.headers.get('content-type') ?? ''}});
    return await body.formData();
  } catch {
    throw new FieldError('Не удалось прочитать форму. Выберите файлы еще раз.');
  }
}
