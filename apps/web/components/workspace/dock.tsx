'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ThemeToggle } from '@/components/workspace/theme-toggle';

/**
 * The dock: the slim column of places, left of the spec list.
 *
 * Three destinations and one control, as icons, because they are visited constantly and
 * read once: the overview, a new spec, and search (the command palette). Each icon's name
 * is real text, shown beside it on hover and on keyboard focus and always read by a screen
 * reader, so an icon is never the only thing that says what a button does.
 *
 * Hidden on a phone, where the top bar carries the same three.
 */

function Icon({ name }: { name: 'overview' | 'new' | 'search' }) {
  return (
    <svg className="dock__icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      {name === 'overview' && (
        <>
          <rect
            x="3"
            y="3"
            width="6"
            height="6"
            rx="1.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <rect
            x="11"
            y="3"
            width="6"
            height="6"
            rx="1.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <rect
            x="3"
            y="11"
            width="6"
            height="6"
            rx="1.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <rect x="11" y="11" width="6" height="6" rx="1.6" fill="currentColor" />
        </>
      )}
      {name === 'new' && (
        <path d="M10 4v12M4 10h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      )}
      {name === 'search' && (
        <>
          <circle cx="9" cy="9" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M13 13l3.6 3.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

export function Dock({ onSearch }: { onSearch: () => void }) {
  const pathname = usePathname();

  return (
    <nav className="dock" aria-label="Workspace">
      <Link className="dock__brand" href="/">
        <span className="rail__mark" aria-hidden="true" />
        <span className="dock__tip">AgentForge home</span>
      </Link>

      <div className="dock__group">
        <Link
          className="dock__item"
          href="/workspace"
          aria-current={pathname === '/workspace' ? 'page' : undefined}
        >
          <Icon name="overview" />
          <span className="dock__tip">Overview</span>
        </Link>

        <Link
          className="dock__item"
          href="/workspace/new"
          aria-current={pathname === '/workspace/new' ? 'page' : undefined}
        >
          <Icon name="new" />
          <span className="dock__tip">New spec</span>
        </Link>

        <button
          className="dock__item"
          type="button"
          onClick={onSearch}
          aria-keyshortcuts="Control+K Meta+K"
        >
          <Icon name="search" />
          <span className="dock__tip">
            Search <kbd>⌘K</kbd>
          </span>
        </button>
      </div>

      <div className="dock__foot">
        <ThemeToggle />
      </div>
    </nav>
  );
}
