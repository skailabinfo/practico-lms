import { useState, type ComponentPropsWithoutRef } from 'react';
import { Eye, EyeOff } from 'lucide-react';

type Props = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'value' | 'defaultValue'> & {
  id: string;
  labelId?: string;
};

export default function PasswordInput({ id, labelId, ...inputProps }: Props) {
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <div className="access-password">
      <input {...inputProps} id={id} type={visible ? 'text' : 'password'} />
      <button type="button" className="access-reveal" aria-controls={id} aria-describedby={labelId}
        aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
        onClick={() => setVisible(current => !current)}>
        <Icon aria-hidden="true" size={19} strokeWidth={1.6} />
      </button>
    </div>
  );
}
