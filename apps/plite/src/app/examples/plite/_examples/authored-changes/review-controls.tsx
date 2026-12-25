'use client';

import { redo, undo } from 'platejs';
import {
  type AuthoredChange,
  type authored,
  authoredChanges,
  authoredDecide,
  authoredSetView,
  authoredSubscribeRefusals,
  authoredView,
} from 'platejs/authored';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';

import { ReviewEditable } from './review-editable';
import { proposal } from './samples';

export const ReviewSurface = ({
  external,
  label,
}: {
  external?: 'codemirror' | 'textarea';
  label: string;
}) => {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const mode = useEditorSelector((currentEditor) =>
    authoredView(currentEditor)
  );

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2" aria-label={`${label} controls`}>
        <Button
          aria-pressed={'intent' in mode && mode.intent === 'propose'}
          onClick={() => authoredSetView(editor, proposal)}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
          variant="outline"
        >
          Suggest
        </Button>
        <Button
          aria-pressed={'intent' in mode && mode.intent === 'edit'}
          onClick={() => authoredSetView(editor, { intent: 'edit' })}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
          variant="outline"
        >
          Edit
        </Button>
        <Button
          aria-pressed={'preview' in mode && mode.preview === 'accepted'}
          onClick={() => authoredSetView(editor, { preview: 'accepted' })}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
          variant="outline"
        >
          Preview accepted
        </Button>
        <Button
          aria-pressed={'preview' in mode && mode.preview === 'proposed'}
          onClick={() => authoredSetView(editor, { preview: 'proposed' })}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
          variant="outline"
        >
          Preview proposed
        </Button>
        <Button
          disabled={readOnly}
          onClick={() => undo(editor)}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
          variant="outline"
        >
          Undo
        </Button>
        <Button
          disabled={readOnly}
          onClick={() => redo(editor)}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
          variant="outline"
        >
          Redo
        </Button>
      </div>
      <ReviewEditable external={external} label={label} />
    </div>
  );
};

export const ReviewCards = ({
  authoring,
}: {
  authoring: ReturnType<typeof authored>;
}) => {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const pending = useEditorSelector((currentEditor) =>
    authoredChanges(currentEditor)
  );
  const [result, setResult] = useState('');

  useEffect(
    () =>
      authoredSubscribeRefusals(editor, ({ message }) => setResult(message)),
    [authoring, editor]
  );

  const byAuthor = (authorId: string) => {
    const changes: AuthoredChange[] = [];
    let cursor: string | undefined;

    do {
      const page = authoredChanges(editor, { authorId, cursor, limit: 200 });

      changes.push(...page.items);
      cursor = page.cursor ?? undefined;
    } while (cursor);

    return changes;
  };

  const decide = (
    action: 'accept' | 'reject',
    changes: readonly AuthoredChange[]
  ) => {
    const outcome = authoredDecide(editor, { action, changes });
    if (!outcome) return;
    setResult(
      outcome.status === 'applied'
        ? `${action === 'accept' ? 'Accepted' : 'Rejected'} ${
            outcome.ids.length
          } proposal${outcome.ids.length === 1 ? '' : 's'}.`
        : `Review result: ${outcome.status}.`
    );
  };

  return (
    <section className="grid gap-3" aria-label="Pending proposals">
      <h2 className="font-semibold">Pending proposals</h2>
      <div className="flex flex-wrap gap-2">
        {(['alice', 'bob'] as const).map((authorId) => (
          <div className="flex gap-2" key={authorId}>
            <Button
              disabled={readOnly}
              onClick={() => decide('accept', byAuthor(authorId))}
              size="sm"
              variant="outline"
            >
              Accept all {authorId === 'alice' ? 'Alice' : 'Bob'}
            </Button>
            <Button
              disabled={readOnly}
              onClick={() => decide('reject', byAuthor(authorId))}
              size="sm"
              variant="outline"
            >
              Reject all {authorId === 'alice' ? 'Alice' : 'Bob'}
            </Button>
          </div>
        ))}
      </div>
      <p aria-live="polite">{result}</p>
      {pending.items.length === 0 ? (
        <p>No pending proposals.</p>
      ) : (
        <ul className="grid gap-2">
          {pending.items.map((change) => (
            <li
              className="flex items-center justify-between gap-3 rounded-lg border p-3"
              key={change.id}
            >
              <span>
                {change.authorId === 'alice' ? 'Alice' : 'Bob'} · {change.kind}
              </span>
              <div className="flex gap-2">
                <Button
                  disabled={readOnly}
                  onClick={() => decide('accept', [change])}
                  size="sm"
                >
                  Accept
                </Button>
                <Button
                  disabled={readOnly}
                  onClick={() => decide('reject', [change])}
                  size="sm"
                  variant="outline"
                >
                  Reject
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pending.cursor ? (
        <p>
          The list shows the first 50 proposals. Author decisions include every
          matching proposal.
        </p>
      ) : null}
    </section>
  );
};
