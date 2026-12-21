/**
 * The theme, as state the toggle and the command palette share.
 *
 * Three states rather than two: light, dark, or follow the system. "Follow the system" is
 * the default and is not a cosmetic nicety — someone whose machine switches at dusk should
 * not have this one app stay bright, and someone who has never touched the control should
 * never have been asked.
 *
 * The choice is stored per browser in `localStorage` and applied to the document element,
 * where `workspace.css` reads it. Nothing is sent to the server: a theme is not an account
 * setting, and making it one would mean a round trip before first paint. A change made in
 * one place (the palette) is broadcast as a window event so the toggle's icon follows.
 */

export const THEME_KEY = 'agentforge-theme';
export const THEME_EVENT = 'agentforge:theme';

export type ThemeChoice = 'system' | 'light' | 'dark';

export function isThemeChoice(value: string | null): value is ThemeChoice {
  return value === 'system' || value === 'light' || value === 'dark';
}

/** Reads the stored choice. Private windows and blocked storage both read as 'system'. */
export function storedTheme(): ThemeChoice {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return isThemeChoice(value) ? value : 'system';
  } catch {
    // Storage can throw outright, not merely return null, when site data is blocked.
    // A theme preference is not worth an exception propagating out of a render.
    return 'system';
  }
}

/** What is on screen now: an explicit choice, or what the system prefers. */
export function effectiveTheme(choice: ThemeChoice, systemDark: boolean): 'light' | 'dark' {
  if (choice === 'system') return systemDark ? 'dark' : 'light';
  return choice;
}

/** The choice that flips what is on screen, used by the palette's "toggle theme". */
export function oppositeTheme(choice: ThemeChoice, systemDark: boolean): 'light' | 'dark' {
  return effectiveTheme(choice, systemDark) === 'dark' ? 'light' : 'dark';
}

/** Applies, remembers and announces a choice. */
export function setTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);

  try {
    window.localStorage.setItem(THEME_KEY, choice);
  } catch {
    // The theme still applies for this page; it simply will not be remembered. That is a
    // better outcome than refusing to switch at all.
  }

  window.dispatchEvent(new CustomEvent<ThemeChoice>(THEME_EVENT, { detail: choice }));
}

/** Whether the system currently prefers dark. False where it cannot be asked. */
export function systemPrefersDark(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false;
}
