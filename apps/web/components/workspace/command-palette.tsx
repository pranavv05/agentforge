'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  buildCommands,
  filterCommands,
  groupResults,
  moveIndex,
  type PaletteCommand,
  type PaletteSpec,
} from '@/components/workspace/palette-model';
import {
  oppositeTheme,
  setTheme,
  storedTheme,
  systemPrefersDark,
} from '@/components/workspace/theme';

/** A group name as an id fragment. */
function slug(group: string): string {
  return group.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/**
 * The command palette: Cmd/Ctrl-K from anywhere in the workspace.
 *
 * Jump to a spec, open any of its documents, start a new one, flip the theme. Built on the
 * native modal `<dialog>`, which is what makes the rest of the page inert while it is open
 * (so Tab cannot leave it), closes on Escape, and sits in the top layer above the drawer
 * and the panes, with no dependency and no focus-trap code of our own to get wrong.
 *
 * Inside, the WAI-ARIA combobox pattern: the text field keeps focus the whole time, the
 * arrow keys move a highlight through a listbox, `aria-activedescendant` tells a screen
 * reader which option that is, and a polite status line says how many matched.
 */
export function CommandPalette({
  open,
  onClose,
  specs,
  currentId,
}: {
  open: boolean;
  onClose: () => void;
  specs: readonly PaletteSpec[];
  currentId: string | null;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const base = useId().replace(/:/g, '');
  const listId = `${base}-list`;

  const commands = useMemo(() => buildCommands(specs, currentId), [specs, currentId]);
  const results = useMemo(() => filterCommands(commands, query), [commands, query]);
  const current = results[Math.min(active, Math.max(results.length - 1, 0))];

  // Open and close the native dialog from state, and start each opening fresh.
  useEffect(() => {
    const node = dialog.current;
    if (node === null) return;
    if (open && !node.open) {
      setQuery('');
      setActive(0);
      // showModal is missing only in very old engines; there the dialog opens non-modally.
      if (typeof node.showModal === 'function') node.showModal();
      else node.setAttribute('open', '');
      input.current?.focus();
    } else if (!open && node.open) {
      node.close();
    }
  }, [open]);

  // Escape, or anything else that closes the dialog natively, has to reach our state.
  useEffect(() => {
    const node = dialog.current;
    if (node === null) return undefined;
    const closed = (): void => {
      onClose();
    };
    node.addEventListener('close', closed);
    return () => {
      node.removeEventListener('close', closed);
    };
  }, [onClose]);

  // Keep the highlighted option in view as the arrows move it.
  useEffect(() => {
    if (current === undefined) return;
    document.getElementById(`${base}-${current.id}`)?.scrollIntoView({ block: 'nearest' });
  }, [base, current]);

  function run(command: PaletteCommand): void {
    onClose();
    if (command.action.type === 'theme') {
      setTheme(oppositeTheme(storedTheme(), systemPrefersDark()));
      return;
    }
    router.push(command.action.href);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (current !== undefined) run(current);
      return;
    }
    const next = moveIndex(active, results.length, event.key);
    if (next !== active || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(next);
    }
  }

  const groups = groupResults(results);

  return (
    <dialog
      ref={dialog}
      className="palette"
      aria-label="Command palette"
      // A click on the backdrop lands on the dialog element itself, never on its content.
      onClick={(event) => {
        if (event.target === dialog.current) onClose();
      }}
    >
      <div className="palette__box">
        <div className="palette__field">
          <svg className="palette__icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M10.4 10.4l3.2 3.2"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <input
            ref={input}
            className="palette__input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={current === undefined ? undefined : `${base}-${current.id}`}
            aria-label="Search specs, documents and commands"
            placeholder="Search specs, documents and commands…"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <kbd className="palette__esc">Esc</kbd>
        </div>

        {/* Grouped as the APG's grouped listbox: each group is labelled by its heading,
            which is presentation, so the heading is read once and never offered as a
            choice. */}
        <div className="palette__list" id={listId} role="listbox" aria-label="Results">
          {groups.map(({ group, items }) => (
            <ul
              className="palette__group"
              role="group"
              aria-labelledby={`${base}-g-${slug(group)}`}
              key={group}
            >
              <li
                className="palette__groupName"
                role="presentation"
                id={`${base}-g-${slug(group)}`}
              >
                {group}
              </li>
              {items.map(({ command, index }) => {
                const selected = index === active;
                return (
                  <li
                    key={command.id}
                    id={`${base}-${command.id}`}
                    role="option"
                    aria-selected={selected}
                    className={`palette__opt${selected ? ' is-active' : ''}`}
                    onMouseMove={() => {
                      if (!selected) setActive(index);
                    }}
                    onClick={() => {
                      run(command);
                    }}
                  >
                    <span className="palette__label">{command.label}</span>
                    {command.hint !== null && <span className="palette__hint">{command.hint}</span>}
                  </li>
                );
              })}
            </ul>
          ))}
        </div>

        {results.length === 0 && (
          <p className="palette__empty">Nothing matches “{query.trim()}”.</p>
        )}

        <p className="palette__foot" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
          <span>
            <kbd>Esc</kbd> close
          </span>
        </p>
        <p className="visually-hidden" role="status">
          {open ? `${String(results.length)} results` : ''}
        </p>
      </div>
    </dialog>
  );
}
