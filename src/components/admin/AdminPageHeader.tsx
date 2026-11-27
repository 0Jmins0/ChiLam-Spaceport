import type { ReactNode } from 'react';

interface AdminPageHeaderProps {
  eyebrow?: string;
  title: string;
  description: string;
  actions?: ReactNode;
}

export function AdminPageHeader({ eyebrow = 'ADMIN CONSOLE', title, description, actions }: AdminPageHeaderProps) {
  return (
    <header className="mb-5 flex flex-col gap-3 border-b border-border-gold/50 pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <p className="text-[11px] tracking-[0.2em] text-accent/80">{eyebrow}</p>
        <h2 className="mt-1 font-heading text-2xl text-text-primary">{title}</h2>
        <p className="mt-1 max-w-2xl text-sm leading-6 text-text-muted">{description}</p>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}
