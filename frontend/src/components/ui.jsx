import { useId } from 'react';
import Icon from './Icon.jsx';

export function Button({ variant = 'primary', size, busy = false, icon, children, ...rest }) {
  const className = ['btn', `btn--${variant}`, size && `btn--${size}`].filter(Boolean).join(' ');
  return (
    <button type="button" className={className} disabled={busy || rest.disabled} aria-busy={busy || undefined} {...rest}>
      {icon && <Icon name={icon} size={18} />}
      {children}
    </button>
  );
}

const CHIP_ICON = { go: 'check', wait: 'clock', block: 'alert', exception: 'alert', neutral: null, info: null };

// A chip is an icon AND a word, so meaning never rests on colour alone.
export function Chip({ tone = 'neutral', children }) {
  return (
    <span className={`chip chip--${tone}`}>
      {CHIP_ICON[tone] && <Icon name={CHIP_ICON[tone]} size={14} />}
      {children}
    </span>
  );
}

export function Notice({ tone = 'info', title, children, action }) {
  return (
    <div className={`notice notice--${tone}`} role={tone === 'block' ? 'alert' : 'status'}>
      <Icon name={tone === 'go' ? 'check' : tone === 'info' ? 'search' : 'alert'} size={20} />
      <div className="notice__body">
        {title && <p className="notice__title">{title}</p>}
        {children && <div>{children}</div>}
        {action}
      </div>
    </div>
  );
}

export function Loading({ children = 'Loading…' }) {
  return (
    <div className="loading" role="status" aria-live="polite">
      <span className="loading__bar" aria-hidden="true" />
      {children}
    </div>
  );
}

export function Empty({ icon = 'inbox', title, children }) {
  return (
    <div className="empty">
      <Icon name={icon} size={28} />
      <p className="empty__title">{title}</p>
      {children && <p className="empty__text">{children}</p>}
    </div>
  );
}

export function Field({ label, hint, error, children }) {
  const id = useId();
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {children({ id, 'aria-invalid': error ? 'true' : undefined, 'aria-describedby': error ? `${id}-e` : hint ? `${id}-h` : undefined })}
      {hint && !error && (
        <span className="field__hint" id={`${id}-h`}>
          {hint}
        </span>
      )}
      {error && (
        <span className="field__error" id={`${id}-e`}>
          {error}
        </span>
      )}
    </div>
  );
}

// A whole-number input with big − / + buttons: made for a thumb, still a real <input> for keyboards.
export function Stepper({ id, value, onChange, min = 0, max = 10000, label, ...aria }) {
  const n = Number(value);
  const clamp = (v) => String(Math.min(max, Math.max(min, v)));
  return (
    <div className="stepper">
      <button type="button" className="stepper__btn" aria-label={`Decrease ${label}`} onClick={() => onChange(clamp((Number.isFinite(n) ? n : min) - 1))}>
        −
      </button>
      <input id={id} className="stepper__input num" inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, ''))} {...aria} />
      <button type="button" className="stepper__btn" aria-label={`Increase ${label}`} onClick={() => onChange(clamp((Number.isFinite(n) ? n : min) + 1))}>
        +
      </button>
    </div>
  );
}
