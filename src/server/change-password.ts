import { auth, validatePasswordLength } from './auth.ts';
import { limitAction } from './http.ts';
import { field, FieldError } from './validation.ts';

export async function changeOwnPassword(form:FormData, headers:Headers, ip:string, userId:string) {
  await limitAction('change-password',ip,userId);
  const currentPassword = field(form,'current_password');
  const newPassword = field(form,'password');
  if (!currentPassword) throw new FieldError('Введите текущий пароль.','current_password');
  validatePasswordLength(newPassword);
  if (newPassword !== field(form,'confirmation')) throw new FieldError('Пароли должны совпадать.','confirmation');
  const result = await auth.api.changePassword({
    body:{currentPassword,newPassword,revokeOtherSessions:true}, headers, asResponse:true,
  });
  if (result.status === 401) return { expired:true as const };
  if (!result.ok) {
    const error = await result.json();
    if (error.code === 'INVALID_PASSWORD') throw new FieldError('Неверный текущий пароль.','current_password');
    throw new FieldError('Не удалось изменить пароль. Попробуйте еще раз.');
  }
  return {expired:false as const, cookies:result.headers.getSetCookie()};
}
