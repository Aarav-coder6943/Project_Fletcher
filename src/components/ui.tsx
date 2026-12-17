import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';

type Variant = 'primary' | 'ghost' | 'quiet' | 'danger';

const VARIANTS: Record<Variant, string> = {
  primary:
    'bg-signal text-void font-semibold hover:bg-[#f0575c] active:bg-signal-soft disabled:bg-signal-deep disabled:text-ash',
  ghost:
    'border border-line-strong text-bone-dim hover:border-bone-dim hover:text-bone disabled:opacity-40',
  quiet: 'text-ash hover:text-bone disabled:opacity-40',
  danger: 'border border-signal-soft text-signal hover:bg-signal-deep disabled:opacity-40',
};

export function Button({
  variant = 'ghost',
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-sm px-4 text-sm tracking-wide transition-colors duration-150 ${VARIANTS[variant]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function IconButton({
  label,
  active = false,
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={`inline-flex size-10 items-center justify-center rounded-sm border transition-colors duration-150 ${
        active
          ? 'border-signal bg-signal-deep text-signal'
          : 'border-line text-ash hover:border-line-strong hover:text-bone'
      } ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Panel({
  children,
  className = '',
  ...rest
}: HTMLAttributes<HTMLElement> & { children: ReactNode; className?: string }) {
  return (
    <section className={`border border-line bg-panel/70 rounded-sm ${className}`} {...rest}>
      {children}
    </section>
  );
}

export function Eyebrow({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={`text-[11px] font-medium uppercase tracking-[0.22em] text-ash-dim ${className}`}
    >
      {children}
    </p>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Array<{ value: T; label: string; hint?: string }>;
  onChange: (next: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(option.value)}
              className={`min-h-11 flex-1 rounded-sm border px-4 py-2 text-left text-sm transition-colors duration-150 ${
                selected
                  ? 'border-signal bg-signal-deep/60 text-bone'
                  : 'border-line bg-panel/60 text-ash hover:border-line-strong hover:text-bone-dim'
              }`}
            >
              <span className="block font-medium">{option.label}</span>
              {option.hint ? (
                <span className="mt-0.5 block text-xs leading-snug text-ash-dim">{option.hint}</span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function Field({
  label,
  hint,
  htmlFor,
  children,
  counter,
}: {
  label: string;
  hint?: string;
  htmlFor: string;
  children: ReactNode;
  counter?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={htmlFor} className="text-sm font-medium text-bone-dim">
          {label}
        </label>
        {counter ? <span className="font-mono text-[11px] text-ash-dim">{counter}</span> : null}
      </div>
      {children}
      {hint ? <p className="text-xs leading-relaxed text-ash-dim">{hint}</p> : null}
    </div>
  );
}

export const inputClass =
  'w-full rounded-sm border border-line bg-ink px-3.5 py-3 text-sm text-bone placeholder:text-ash-dim/70 transition-colors focus:border-line-strong';
