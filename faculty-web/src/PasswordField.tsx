import { useEffect, useId, useState, type ComponentProps } from 'react';
import './password-field.css';

export function PasswordField({ label, disabled, readOnly, ...input }: {
  label: string;
} & Omit<ComponentProps<'input'>, 'id' | 'type'>) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const locked = disabled || readOnly;
  useEffect(() => { if (locked) setVisible(false); }, [locked]);
  const show = visible && !locked;

  return <div className="password-field">
    <label htmlFor={id}>{label}</label>
    <div className="password-control">
      <input {...input} id={id} type={show ? 'text' : 'password'}
        disabled={disabled} readOnly={readOnly} spellCheck={false} autoCapitalize="none"/>
      <button type="button" className="password-toggle" disabled={locked}
        aria-label={`${show ? 'Hide' : 'Show'} ${label.toLowerCase()}`} aria-controls={id}
        onClick={() => setVisible(value => !value)}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
          strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/>
          <circle cx="12" cy="12" r="2.5"/>
          {show && <path d="m3 3 18 18"/>}
        </svg>
      </button>
    </div>
  </div>;
}
