import { randomUUID } from 'node:crypto';
import { mcp } from '@better-auth/mcp';
import { jwt } from 'better-auth/plugins';
import { betterAuth } from 'better-auth';
import { hashPassword } from 'better-auth/crypto';
import type { PoolClient } from 'pg';
import { authSecret, origin } from './config.ts';
import { db } from './db.ts';
import { enqueuePasswordReset, passwordResetLifetime } from './mail.ts';
import { FieldError, normalizeEmail } from './validation.ts';

export const mcpResource = origin + '/mcp';
export const studentMcpResource = mcpResource + '/student';
export const teacherMcpResource = mcpResource + '/teacher';
export const studyScope = 'study:read';
export const teachingScope = 'teaching:manage';
export const contentScope = 'content:write';
export const mailScope = 'mail:write';
export const adminScope = 'platform:manage';
export const courseManagementScope = 'courses:manage';
export const appearanceScope = 'appearance:write';

export const auth = betterAuth({
  database: db,
  baseURL: origin,
  secret: authSecret,
  disabledPaths: ['/token'],
  plugins: [
    jwt({ disableSettingJwtHeader:true }),
    mcp({
      resource:mcpResource, loginPage:'/connect/login', consentPage:'/connect/consent',
      resources:[
        {identifier:studentMcpResource,allowedScopes:[studyScope,'offline_access']},
        {identifier:teacherMcpResource,allowedScopes:[teachingScope,courseManagementScope,'offline_access']},
      ],
      clientRegistrationDefaultResources:[studentMcpResource,teacherMcpResource],
      scopes:[contentScope,mailScope,appearanceScope,courseManagementScope,adminScope,studyScope,teachingScope,'offline_access'], grantTypes:['authorization_code','refresh_token'],
      allowDynamicClientRegistration:true, allowUnauthenticatedClientRegistration:true,
      clientRegistrationDefaultApplicationType:'infer',
      clientRegistrationDefaultScopes:[contentScope,mailScope,appearanceScope,courseManagementScope,adminScope,studyScope,teachingScope,'offline_access'],
      accessTokenExpiresIn:600, refreshTokenExpiresIn:60 * 60 * 24 * 30,
    }),
  ],
  emailAndPassword: {
    enabled:true, disableSignUp:true, requireEmailVerification:true, minPasswordLength:10,
    resetPasswordTokenExpiresIn:passwordResetLifetime, revokeSessionsOnPasswordReset:true,
    sendResetPassword:({ user, token }) => enqueuePasswordReset(user.id,token),
  },
  verification: { storeInDatabase:true, storeIdentifier:'hashed' },
  advanced: { useSecureCookies: origin.startsWith('https:') },
  rateLimit: { enabled: true },
});

export type Identity = { id: string; name: string; email: string; role: 'admin' | 'editor' | 'student' | 'teacher' };

export function isStaff(user: Identity | null) {
  return user?.role === 'admin' || user?.role === 'editor';
}

export function homeFor(user: Identity | null) {
  if (user?.role === 'admin') return '/admin/groups';
  if (user?.role === 'editor') return '/admin/courses';
  if (user?.role === 'teacher') return '/teacher';
  return user ? '/courses' : '/login';
}

export async function setCredential(connection: PoolClient, userId: string, passwordHash: string) {
  await connection.query(
    `INSERT INTO account (id, "userId", "providerId", "accountId", password)
     VALUES ($1,$2,'credential',$2,$3)`, [randomUUID(), userId, passwordHash],
  );
}

export function validatePasswordLength(password: string) {
  if (password.length < 10 || password.length > 128) {
    throw new FieldError('Введите пароль длиной от 10 до 128 символов.', 'password');
  }
}

export function passwordHash(password: string) {
  validatePasswordLength(password);
  return hashPassword(password);
}

export async function signIn(email: string, password: string, headers: Headers, rememberMe = true) {
  const result = await auth.api.signInEmail({
    body: { email: normalizeEmail(email), password, rememberMe },
    headers,
    asResponse: true,
  });
  if (!result.ok) {
    const message = result.status === 429 ? 'Слишком много попыток. Попробуйте позже.' : 'Проверьте email и пароль.';
    throw new FieldError(message, 'email');
  }
  return result.headers.getSetCookie();
}

export async function passwordResetAvailable(token: string) {
  if (!/^[a-zA-Z0-9_-]{24}$/.test(token)) return false;
  const { internalAdapter } = await auth.$context;
  const verification = await internalAdapter.findVerificationValue(`reset-password:${token}`);
  return Boolean(verification && verification.expiresAt.getTime() > Date.now());
}
