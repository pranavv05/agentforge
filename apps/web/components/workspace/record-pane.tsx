import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The right-hand pane for a record of the spec (the audit log, the trace matrix), in the
 * document pane's place and with its frame: a way back on a phone, a name, a close.
 */
export function RecordPane({
  specId,
  name,
  children,
}: {
  specId: string;
  name: string;
  children: ReactNode;
}) {
  return (
    <aside className="pane pane--record" aria-label={name}>
      <header className="pane__head">
        <Link className="pane__back" href={`/workspace/${specId}`}>
          <span aria-hidden="true">←</span> Conversation
        </Link>
        <span className="pane__name">{name}</span>
        <Link className="pane__close" href={`/workspace/${specId}`} aria-label={`Close ${name}`}>
          ✕
        </Link>
      </header>

      <div className="pane__doc" role="region" aria-label={`${name} detail`} tabIndex={0}>
        {children}
      </div>
    </aside>
  );
}
