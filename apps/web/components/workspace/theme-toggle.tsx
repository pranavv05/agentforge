'use client';

import { useEffect, useState } from 'react';
import {
  THEME_EVENT,
  isThemeChoice,
  setTheme,
  storedTheme,
  type ThemeChoice,
} from '@/components/workspace/theme';

/**
 * Light, dark, or follow the system: one button that cycles the three. The state itself
 * lives in `theme.ts`, shared with the command palette, and this button follows a change
 * made there.
 */

const NEXT: Record<ThemeChoice, ThemeChoice> = { system: 'light', light: 'dark', dark: 'system' };

const LABEL: Record<ThemeChoice, string> = {
  system: 'Theme: follows your system',
  light: 'Theme: light',
  dark: 'Theme: dark',
};

/** A sun, a moon, or a half-filled circle for "follow the system". */
function Icon({ choice }: { choice: ThemeChoice }) {
  if (choice === 'light') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <circle cx="8" cy="8" r="3.2" fill="currentColor" />
        {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
          <line
            key={deg}
            x1="8"
            y1="1.4"
            x2="8"
            y2="3.1"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            transform={`rotate(${String(deg)} 8 8)`}
          />
        ))}
      </svg>
    );
  }

  if (choice === 'dark') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" fill="currentColor" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="5.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 2.6a5.4 5.4 0 0 1 0 10.8Z" fill="currentColor" />
    </svg>
  );
}

export function ThemeToggle() {
  // Starts at 'system' on both server and client so the first client render matches the
  // HTML. The real choice is read in the effect below; the inline script in the layout
  // has already applied it to the document, so the page itself never flashes.
  const [choice, setChoice] = useState<ThemeChoice>('system');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setChoice(storedTheme());
    setReady(true);

    // The palette can change the theme too; follow it so the icon is never stale.
    const follow = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (typeof detail === 'string' && isThemeChoice(detail)) setChoice(detail);
    };
    window.addEventListener(THEME_EVENT, follow);
    return () => {
      window.removeEventListener(THEME_EVENT, follow);
    };
  }, []);

  function cycle(): void {
    setTheme(NEXT[choice]);
  }

  return (
    <button
      className="themeBtn"
      type="button"
      onClick={cycle}
      // Until the stored choice is read, the icon would be wrong for anyone who chose
      // dark. Hiding the label from assistive tech for that instant is better than
      // announcing the wrong state.
      aria-label={ready ? `${LABEL[choice]}. Change theme.` : 'Change theme'}
      title={ready ? LABEL[choice] : undefined}
    >
      <Icon choice={choice} />
    </button>
  );
}
