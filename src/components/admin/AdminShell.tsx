'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/cn';
import { ADMIN_NAVIGATION } from './admin-navigation';

interface AdminShellProps {
  adminName: string;
  children: ReactNode;
}

function isCurrentRoute(pathname: string, href: string) {
  return href === '/admin' ? pathname === href : pathname.startsWith(href);
}

export function AdminShell({ adminName, children }: AdminShellProps) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="min-h-screen bg-bg-darker pt-16">
      <div className="border-b border-border-gold bg-bg-dark/95 px-4 py-3 lg:hidden">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs tracking-[0.18em] text-accent">ADMIN CONSOLE</p>
            <p className="mt-0.5 text-sm text-text-secondary">管理员工作台</p>
          </div>
          <button
            type="button"
            onClick={() => setMobileOpen((current) => !current)}
            className="flex h-9 w-9 items-center justify-center rounded-md border border-border-gold text-text-secondary transition-colors hover:border-accent hover:text-accent"
            aria-label={mobileOpen ? '关闭管理导航' : '打开管理导航'}
            aria-expanded={mobileOpen}
          >
            <span aria-hidden="true" className="text-lg leading-none">
              {mobileOpen ? '×' : '≡'}
            </span>
          </button>
        </div>
        {mobileOpen && (
          <nav className="mt-3 grid gap-1 border-t border-border-gold/40 pt-3">
            {ADMIN_NAVIGATION.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className={cn(
                  'flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors',
                  isCurrentRoute(pathname, item.href)
                    ? 'bg-accent/15 text-accent'
                    : 'text-text-secondary hover:bg-white/5 hover:text-text-primary',
                )}
              >
                <span className="w-7 text-[10px] font-semibold tracking-wider text-accent/70">
                  {item.code}
                </span>
                {item.label}
              </Link>
            ))}
          </nav>
        )}
      </div>

      <div className="mx-auto grid max-w-[1600px] lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="sticky top-16 hidden h-[calc(100vh-4rem)] border-r border-border-gold bg-bg-dark/60 lg:flex lg:flex-col">
          <div className="border-b border-border-gold/50 px-5 py-5">
            <p className="text-[11px] tracking-[0.2em] text-accent">ADMIN CONSOLE</p>
            <h1 className="mt-1 font-heading text-lg text-text-primary">管理员工作台</h1>
          </div>
          <nav className="flex-1 space-y-1 px-3 py-4">
            {ADMIN_NAVIGATION.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  'flex gap-3 rounded-md border px-3 py-2.5 transition-colors',
                  isCurrentRoute(pathname, item.href)
                    ? 'border-accent/40 bg-accent/10 text-accent'
                    : 'border-transparent text-text-secondary hover:border-border-gold hover:bg-white/[0.03] hover:text-text-primary',
                )}
              >
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded border border-current/30 text-[10px] font-semibold tracking-wider">
                  {item.code}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{item.label}</span>
                  <span className="mt-0.5 block truncate text-[11px] text-text-muted">
                    {item.description}
                  </span>
                </span>
              </Link>
            ))}
          </nav>
          <div className="border-t border-border-gold/50 px-5 py-4">
            <p className="text-[11px] text-text-muted">当前管理员</p>
            <p className="mt-1 truncate text-sm text-text-secondary">{adminName}</p>
            <Link href="/" className="mt-3 inline-flex text-xs text-accent hover:text-accent-hover">
              返回网站前台
            </Link>
          </div>
        </aside>

        <main className="min-w-0 px-4 py-5 sm:px-6 lg:px-8 lg:py-7">{children}</main>
      </div>
    </div>
  );
}
