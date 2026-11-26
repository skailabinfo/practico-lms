import { useState, type ReactNode } from 'react';
import { Eye, EyeOff, Pause, Play } from 'lucide-react';

interface SignInPageProps {
  title: string;
  description?: string;
  children: ReactNode;
}

export function SignInPage({ title, description, children }: SignInPageProps) {
  return (
    <div className="access-page">
      <section className="access-column" aria-labelledby="access-title">
        <a className="access-brand" href="/login">
          <img src="/brand/practico-logo.png" alt="Practico" width="477" height="131" />
        </a>
        <div className="access-content">
          <header className="access-intro">
            <h1 id="access-title">{title}</h1>
            {description && <p>{description}</p>}
          </header>
          {children}
        </div>
      </section>
      <div className="access-art">
        <label className="access-motion" title="Пауза анимации">
          <input type="checkbox" aria-label="Пауза анимации" />
          <Pause aria-hidden="true" size={18} />
          <Play aria-hidden="true" size={18} />
        </label>
      </div>
    </div>
  );
}

export function SignInPassword({ invalid }: { invalid: boolean }) {
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <div className="field">
      <label htmlFor="password">Пароль</label>
      <div className="access-password">
        <input id="password" name="password" type={visible ? 'text' : 'password'}
          autoComplete="current-password" maxLength={128} placeholder="Введите пароль" required
          aria-invalid={invalid || undefined} aria-describedby={invalid ? 'form-error' : undefined} />
        <button type="button" className="access-reveal" aria-controls="password"
          aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
          onClick={() => setVisible(current => !current)}>
          <Icon aria-hidden="true" size={19} strokeWidth={1.6} />
        </button>
      </div>
    </div>
  );
}
