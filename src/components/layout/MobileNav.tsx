'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { siteConfig } from '@/config/site';
import { cn } from '@/lib/cn';
import { useAuth } from '@/components/auth/AuthProvider';
import { useEditMode } from '@/components/edit/EditModeProvider';
import { useVisibleNavItems } from './useVisibleNavItems';

interface MobileNavProps {
  open: boolean;
  onClose: () => void;
}

export function MobileNav({ open, onClose }: MobileNavProps) {
  const pathname = usePathname();
  const { user, loading, openLogin, logout } = useAuth();
  const { canShowEditButton, editMode, toggleEditMode } = useEditMode();
  const navItems = useVisibleNavItems();

  return (
    <div
      className={cn(
        'fixed inset-0 z-50 transition-opacity duration-300 md:hidden',
        open ? 'opacity-100' : 'pointer-events-none opacity-0',
      )}
    >
      {/* Backdrop */}
      <div className="absolute inset-0 bg-bg-dark/80" onClick={onClose} />

      {/* Panel */}
      <div
        className={cn(
          'absolute right-0 top-0 h-full w-72 bg-bg-dark border-l border-border-gold p-8 transition-transform duration-300',
          open ? 'translate-x-0' : 'translate-x-full',
        )}
      >
        {/* Close button */}
        <button
          onClick={onClose}
          className="mb-12 text-text-secondary hover:text-accent transition-colors"
          aria-label="关闭菜单"
        >
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1"
          >
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>

        {/* Nav items */}
        <nav className="flex flex-col gap-6">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={onClose}
              className={cn(
                'text-lg tracking-wide transition-colors duration-150',
                (item.href === '/' ? pathname === '/' : pathname.startsWith(item.href))
                  ? 'text-accent'
                  : 'text-text-secondary hover:text-accent',
              )}
            >
              <span>{item.label}</span>
              <span className="ml-2 text-xs text-text-muted">{item.labelEn}</span>
            </Link>
          ))}
        </nav>

        {/* Auth */}
        <div className="mt-8 pt-6 border-t border-border-gold/30">
          {loading ? null : user ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-full border border-border-gold bg-accent/10 text-xs text-accent">
                  {(user.displayName || user.username).charAt(0).toUpperCase()}
                </span>
                <span className="text-sm text-text-primary truncate">
                  {user.displayName || user.username}
                </span>
              </div>
              {user.role === 'ADMIN' && (
                <Link
                  href="/admin"
                  onClick={onClose}
                  className="block text-sm text-accent transition-colors hover:text-accent-hover"
                >
                  管理工作台
                </Link>
              )}
              <button
                onClick={() => {
                  logout();
                  onClose();
                }}
                className="text-sm text-text-muted hover:text-accent transition-colors"
              >
                退出登录
              </button>
            </div>
          ) : (
            <button
              onClick={() => {
                openLogin();
                onClose();
              }}
              className="text-sm text-accent hover:underline"
            >
              登录 / 注册
            </button>
          )}
        </div>

        {/* Edit Mode Toggle */}
        {canShowEditButton && (
          <div className="mt-4 pt-4 border-t border-border-gold/30">
            <button
              onClick={() => {
                toggleEditMode();
                onClose();
              }}
              className={cn(
                'flex items-center gap-2 text-sm tracking-wide transition-all duration-200',
                editMode ? 'text-accent' : 'text-text-muted hover:text-accent',
              )}
            >
              <svg
                className="h-4 w-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={1.5}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10"
                />
              </svg>
              {editMode ? '编辑模式 · 已开启' : '编辑模式'}
            </button>
          </div>
        )}

        {/* Logo at bottom */}
        <div className="absolute bottom-8 left-8">
          <p className="font-heading text-sm tracking-wider text-accent/50">{siteConfig.name}</p>
        </div>
      </div>
    </div>
  );
}
