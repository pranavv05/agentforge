'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@agentforge/contract';
import { announce } from '@/components/workspace/announcer';

const client = createClient();

/**
 * Which repository's CI verifies this spec's tasks.
 *
 * Linked, the spec's `complete_task` records a claim that the repository's own GitHub
 * Actions checks, and this server never runs the tests. The chip says which repository
 * that is; a reviewer can change it in place. Linking is on the audit record.
 */
export function GithubLink({
  specId,
  repo,
  canEdit,
}: {
  specId: string;
  repo: string | null;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(repo ?? '');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function save(next: string | null): Promise<void> {
    setError(null);
    setPending(true);
    try {
      await client.linkGithubRepo(specId, next);
      setEditing(false);
      announce(
        next === null ? 'Unlinked from GitHub.' : `Linked to ${next}. Its CI verifies tasks now.`,
      );
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not save.');
    } finally {
      setPending(false);
    }
  }

  if (editing) {
    return (
      <form
        className="ghlink"
        onSubmit={(event) => {
          event.preventDefault();
          const next = value.trim();
          void save(next.length === 0 ? null : next);
        }}
      >
        <label className="visually-hidden" htmlFor={`gh-${specId}`}>
          GitHub repository, owner/name
        </label>
        <input
          id={`gh-${specId}`}
          className="ghlink__input mono"
          value={value}
          placeholder="owner/name"
          pattern="[A-Za-z0-9_.\-]+/[A-Za-z0-9_.\-]+"
          onChange={(event) => {
            setValue(event.target.value);
          }}
        />
        <button className="tool" type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save'}
        </button>
        <button
          className="tool"
          type="button"
          onClick={() => {
            setEditing(false);
            setValue(repo ?? '');
          }}
        >
          Cancel
        </button>
        {error !== null && (
          <span className="ghlink__error" role="alert">
            {error}
          </span>
        )}
      </form>
    );
  }

  if (repo === null) {
    return canEdit ? (
      <button
        className="tool"
        type="button"
        title="Have this repository's GitHub Actions verify each task, so this server never runs its tests"
        onClick={() => {
          setEditing(true);
        }}
      >
        Link GitHub
      </button>
    ) : null;
  }

  return (
    <span className="chip chip--quiet" title={`Tasks are verified by ${repo}'s GitHub Actions`}>
      CI: <span className="mono">{repo}</span>
      {canEdit && (
        <button
          className="ghlink__edit"
          type="button"
          aria-label={`Change the linked repository, ${repo}`}
          onClick={() => {
            setEditing(true);
          }}
        >
          Change
        </button>
      )}
    </span>
  );
}
