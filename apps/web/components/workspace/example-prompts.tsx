'use client';

/**
 * Example requests that fill the composer when chosen.
 *
 * These were plain list items that looked like suggestions and did nothing when clicked,
 * which is worse than not offering them: it teaches a new user that the interface is
 * decorative on the very first screen they see.
 *
 * They talk to the composer through a window event rather than shared state, because the
 * two sit in different parts of a server-rendered page and lifting state between them
 * would turn the whole empty screen into one client component for the sake of a click.
 */

export const PREFILL_EVENT = 'agentforge:prefill';

export interface Example {
  /** A few words naming what the request exercises, so the list can be scanned. */
  readonly label: string;
  /** The request itself, exactly as it goes into the composer. */
  readonly text: string;
}

export function ExamplePrompts({ examples }: { examples: readonly Example[] }) {
  return (
    <div className="examples">
      <p className="examples__title" aria-hidden="true">
        Or start from an example
      </p>
      <ul className="examples__list" aria-label="Example requests">
        {examples.map((example) => (
          <li key={example.text}>
            <button
              className="examples__item"
              type="button"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent<string>(PREFILL_EVENT, { detail: example.text }),
                );
              }}
            >
              <span className="examples__label">{example.label}</span>
              <span className="examples__text">{example.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
