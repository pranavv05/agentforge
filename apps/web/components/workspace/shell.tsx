'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Rail, type RailThread } from '@/components/workspace/rail';
import { Dock } from '@/components/workspace/dock';
import { CommandPalette } from '@/components/workspace/command-palette';

/**
 * The workspace frame: the dock, the spec rail, the command palette, and on a phone the
 * drawer that holds the rail.
 *
 * At desktop width the dock and the rail are simply the first two columns.
 * Below the breakpoint it becomes an off-canvas drawer behind a top bar, because the
 * stacked arrangement it replaces gave the thread list around 60% of a phone screen
 * before the conversation started — shrinking a sidebar does not fix a layout whose
 * problem is that it is a sidebar.
 *
 * The drawer is a disclosure, not a modal: it closes on Escape, on choosing a thread,
 * and on tapping the scrim, and focus returns to the button that opened it. It is not a
 * focus trap, because it does not claim to make the page behind it inert — the scrim is
 * a tap target, not a barrier — and a trap that fails to trap is worse than none.
 */
export function Shell({
  threads,
  user,
  children,
}: {
  threads: readonly RailThread[];
  user: { readonly name: string; readonly role: string };
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const params = useParams<{ id?: string }>();

  const openPalette = useCallback(() => {
    setOpen(false);
    setPalette(true);
  }, []);
  const closePalette = useCallback(() => {
    setPalette(false);
  }, []);

  // Cmd-K on a Mac, Ctrl-K elsewhere, from anywhere in the workspace. Also "/" when the
  // reader is not typing, the convention most developer tools share.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      const chord = event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey);
      if (chord || (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey)) {
        event.preventDefault();
        setOpen(false);
        setPalette((value) => (chord ? !value : true));
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  // Escape closes, and focus goes back to where the user was.
  useEffect(() => {
    if (!open) return undefined;

    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      toggle.current?.focus();
    };

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Opening moves focus into the drawer; otherwise a keyboard user opens a menu and is
  // still tabbing through the page behind it.
  useEffect(() => {
    if (open) rail.current?.querySelector<HTMLElement>('a, button')?.focus();
  }, [open]);

  return (
    <>
      <header className="mbar">
        <button
          ref={toggle}
          className="mbar__menu"
          type="button"
          aria-expanded={open}
          aria-controls="thread-rail"
          onClick={() => {
            setOpen((value) => !value);
          }}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <path
              d="M3 5.5h14M3 10h14M3 14.5h14"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
          <span className="visually-hidden">Specs</span>
        </button>

        <Link className="mbar__brand" href="/workspace">
          <span className="rail__mark" aria-hidden="true" />
          AgentForge
        </Link>

        <button className="mbar__search" type="button" onClick={openPalette}>
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M10.4 10.4l3.2 3.2"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <span className="visually-hidden">Search</span>
        </button>

        <Link className="mbar__new" href="/workspace/new">
          <span aria-hidden="true">+</span> New
        </Link>
      </header>

      <Dock onSearch={openPalette} />

      <div
        id="thread-rail"
        ref={rail}
        className={`railWrap${open ? ' is-open' : ''}`}
        // Choosing a thread is navigation, so the drawer gets out of the way. Handled
        // here, once, rather than with a route listener that would also need a Suspense
        // boundary for the search params.
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('a')) setOpen(false);
        }}
      >
        {/* Shown by the phone stylesheet only. The drawer covers the top bar, so without
            its own close control the only way out by touch is tapping the scrim, which
            nothing on screen says you can do. */}
        <div className="railWrap__head">
          <span className="railWrap__title">Specs</span>
          <button
            className="railWrap__close"
            type="button"
            onClick={() => {
              setOpen(false);
              toggle.current?.focus();
            }}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
              <path
                d="M5 5l10 10M15 5L5 15"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
            <span className="visually-hidden">Close the spec list</span>
          </button>
        </div>
        <Rail threads={threads} user={user} />
      </div>

      {open && (
        <button
          className="scrim"
          type="button"
          tabIndex={-1}
          aria-label="Close the spec list"
          onClick={() => {
            setOpen(false);
            toggle.current?.focus();
          }}
        />
      )}

      {children}

      <CommandPalette
        open={palette}
        onClose={closePalette}
        specs={threads}
        currentId={params.id ?? null}
      />
    </>
  );
}
