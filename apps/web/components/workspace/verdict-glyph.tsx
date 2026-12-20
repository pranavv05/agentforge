import type { Verdict } from '@/components/workspace/gate-model';

/**
 * The one shape per verdict: a tick, a cross, an exclamation, a dash.
 *
 * Shape carries the meaning and colour only reinforces it, so a reader who cannot tell
 * red from green — or who prints the page — loses nothing. Decorative to assistive
 * technology: every place that draws a glyph also writes the verdict as a word.
 */
export function VerdictGlyph({ verdict, size = 16 }: { verdict: Verdict; size?: number }) {
  return (
    <svg
      className={`glyph glyph--${verdict}`}
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      {verdict === 'none' ? (
        <circle
          cx="8"
          cy="8"
          r="6.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeDasharray="2.2 2"
        />
      ) : (
        <circle cx="8" cy="8" r="7.25" fill="currentColor" />
      )}
      {verdict === 'pass' && (
        <path
          d="M4.9 8.3l2.1 2.1 4.1-4.5"
          fill="none"
          stroke="var(--glyph-ink)"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {verdict === 'fail' && (
        <path
          d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8"
          fill="none"
          stroke="var(--glyph-ink)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      )}
      {verdict === 'warn' && (
        <path
          d="M8 4.6v4.1M8 11.2v.1"
          fill="none"
          stroke="var(--glyph-ink)"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      )}
      {verdict === 'none' && (
        <path d="M5.6 8h4.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      )}
    </svg>
  );
}
