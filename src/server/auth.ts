import { randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { hashPassword } from 'better-auth/crypto';
import type { PoolClient } from 'pg';
import { authSecret, origin } from './config.ts';
import { db } from './db.ts';
import { FieldError, normalizeEmail } from './validation.ts';

export const auth = betterAuth({
  database: db,
  baseURL: origin,
  secret: authSecret,
  emailAndPassword: { enabled: true, disableSignUp: true, requireEmailVerification: true, minPasswordLength: 10 },
  advanced: { useSecureCookies: origin.startsWith('https:') },
  rateLimit: { enabled: true },
});

export type Identity = { id: string; name: string; email: string; role: 'admin' | 'student' };

export async function setCredential(connection: PoolClient, userId: string, passwordHash: string) {
  await connection.query(
    `INSERT INTO account (id, "userId", "providerId", "accountId", password)
     VALUES ($1,$2,'credential',$2,$3)`, [randomUUID(), userId, passwordHash],
  );
}

export function passwordHash(password: string) {
  if (password.length < 10 || password.length > 128) {
    throw new FieldError('Введите пароль длиной от 10 до 128 символов.', 'password');
  }
  return hashPassword(password);
}

export async function signIn(email: string, password: string, headers: Headers) {
  const result = await auth.api.signInEmail({
    body: { email: normalizeEmail(email), password },
    headers,
    asResponse: true,
  });
  if (!result.ok) {
    const message = result.status === 429 ? 'Слишком много попыток. Попробуйте позже.' : 'Проверьте email и пароль.';
    throw new FieldError(message, 'email');
  }
  return result.headers.getSetCookie();
}
