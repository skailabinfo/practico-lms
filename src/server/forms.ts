import { Buffer } from 'node:buffer';
import { FieldError } from './validation.ts';

export async function readLimitedForm(request: Request,maxBytes: number,sizeMessage: string) {
  const tooLarge = () => new FieldError(sizeMessage);
  if (Number(request.headers.get('content-length')) > maxBytes) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new FieldError('Заполните форму.');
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
  try {
    const body = new Response(Buffer.concat(chunks),{headers:{'content-type':request.headers.get('content-type') ?? ''}});
    return await body.formData();
  } catch {
    throw new FieldError('Не удалось прочитать форму. Выберите файлы еще раз.');
  }
}
