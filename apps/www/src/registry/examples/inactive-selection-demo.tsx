'use client';

import { cn } from 'cn';
import { LinkIcon } from 'lucide-react';
import {
  ends,
  findAbove,
  hasEdits,
  isCollapsed,
  linkParseDraft,
  LinkPlugin,
  linkUpsert,
  point,
  rangeOf,
  rootsReplace,
  runsIn,
  select,
  selectionOf,
  span,
  textOf,
} from 'platejs';
import { focusEditor, scrollEditorIntoView } from 'platejs/dom';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';

import {
  inactiveSelectionValue,
  suggestedLink,
} from './values/inactive-selection-value';

export default function InactiveSelectionDemo() {
  const [edited, setEdited] = React.useState(false);
  const [draft, setDraft] = React.useState<{
    phrase: string;
    suggested: boolean;
    url: string;
  } | null>(null);
  const editor = useCreateEditor({
    initialValue: inactiveSelectionValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...ListKit, ...LinkKit],
  });
  const parsed = linkParseDraft(editor, draft?.url ?? '');

  React.useEffect(
    () =>
      editor.subscribe((receipt) => {
        if (hasEdits(receipt)) setEdited(true);
      }),
    [editor]
  );

  const selectedLink = () => {
    const range = rangeOf(selectionOf(editor));

    return range ? findAbove(editor, LinkPlugin.key, range.focus) : null;
  };

  const selectLinkTarget = () => {
    const link = selectedLink();

    if (link) {
      if (!editor.readOnly) {
        editor.update((tx) => {
          select(tx, {
            anchor: point(link.start, link.root),
            focus: point(link.end, link.root),
          });
        });
      }

      return;
    }

    const { phrase } = suggestedLink;
    let found: { from: number; to: number } | null = null;
    for (const run of runsIn(editor.doc, span(0, editor.doc.size()))) {
      const idx = run.text.indexOf(phrase);
      if (idx !== -1) {
        found = { from: run.from + idx, to: run.from + idx + phrase.length };
        break;
      }
    }

    if (!found) return;

    if (!editor.readOnly) {
      const target = found;
      editor.update((tx) => {
        select(tx, {
          anchor: point(target.from),
          focus: point(target.to),
        });
      });
    }
  };

  const openDraft = () => {
    const initialRange = rangeOf(selectionOf(editor));
    const suggested = !initialRange || isCollapsed(initialRange);

    if (suggested) selectLinkTarget();
    // The selection is painted only when the editor itself loses focus to a
    // marked control, so focus it before the URL field takes over.
    focusEditor(editor);

    const range = rangeOf(selectionOf(editor));

    if (range) {
      void scrollEditorIntoView(editor, range.focus);
    }
    const linkUrl = selectedLink()?.node.url;

    setDraft({
      phrase: range ? textOf(editor, range) : '',
      suggested,
      url: typeof linkUrl === 'string' ? linkUrl : suggestedLink.url,
    });
  };

  const cancelDraft = () => {
    if (draft?.suggested && !editor.readOnly) {
      const range = rangeOf(selectionOf(editor));
      if (range) {
        const { to, root } = ends(range);
        editor.update((tx) => {
          select(tx, point(to, root));
        });
      }
    }
    focusEditor(editor);
  };

  const applyDraft = (event: React.SubmitEvent) => {
    event.preventDefault();

    if (!parsed.ok) return;

    editor.update((tx) => {
      linkUpsert(tx, { url: parsed.url });

      const range = rangeOf(selectionOf(tx));
      const link = range && findAbove(tx, LinkPlugin.key, range.focus);
      if (link) select(tx, point(link.end + 1, link.root));
    });
    focusEditor(editor);
  };

  const reset = () => {
    editor.update((tx) => {
      rootsReplace(tx, undefined, inactiveSelectionValue);
    });
    setEdited(false);
  };

  return (
    <EditorRoot editor={editor}>
      <EditorFrame data-inactive-selection-demo="">
        <div
          className="@container shrink-0 border-b bg-muted/30"
          data-slot="inactive-selection-bar"
        >
          <div className="flex items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] @max-lg:flex-col @max-lg:items-stretch max-lg:pointer-coarse:ps-3 max-lg:pointer-coarse:pe-3">
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <span
                aria-hidden
                className={cn(
                  'size-2 shrink-0 rounded-full border border-muted-foreground',
                  draft && 'border-primary bg-primary'
                )}
              />
              <span className="truncate font-medium" role="status">
                {draft ? (
                  <>
                    <span className="text-muted-foreground">Linking</span>{' '}
                    {draft.phrase || 'at the cursor'}
                  </>
                ) : (
                  `Launch brief${edited ? ' · Edited' : ''}`
                )}
              </span>
            </div>
            <div className="flex min-w-0 items-center gap-1 @lg:shrink-0">
              {draft ? (
                <Button
                  className="h-11 sm:h-8"
                  size="sm"
                  variant="ghost"
                  onClick={cancelDraft}
                >
                  Cancel
                </Button>
              ) : (
                <Button
                  className="h-11 sm:h-8 @max-lg:flex-1"
                  disabled={!edited}
                  size="sm"
                  variant="ghost"
                  onClick={reset}
                >
                  Reset
                </Button>
              )}
              <form
                className="flex min-w-0 items-center gap-2 @max-lg:flex-1"
                data-editor-keep-selection-visible=""
                onSubmit={applyDraft}
              >
                {draft ? (
                  <>
                    <Input
                      aria-label="Link URL"
                      autoCapitalize="none"
                      autoComplete="off"
                      autoCorrect="off"
                      autoFocus
                      className="h-11 bg-background text-base sm:h-8 sm:text-sm @lg:w-64"
                      enterKeyHint="go"
                      inputMode="url"
                      placeholder="Paste a link"
                      spellCheck={false}
                      value={draft.url}
                      onChange={(event) =>
                        setDraft({ ...draft, url: event.target.value })
                      }
                      onFocus={(event) => event.currentTarget.select()}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') cancelDraft();
                      }}
                    />
                    <Button
                      className="h-11 sm:h-8"
                      disabled={!parsed.ok}
                      size="sm"
                      type="submit"
                    >
                      Apply
                    </Button>
                  </>
                ) : (
                  <Button
                    className="h-11 sm:h-8 @max-lg:w-full"
                    size="sm"
                    type="button"
                    onClick={openDraft}
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    <LinkIcon />
                    Add link
                  </Button>
                )}
              </form>
            </div>
          </div>
        </div>
        <EditorContainer onFocus={() => setDraft(null)}>
          <Editor
            aria-label="Launch brief"
            className="[&_h1]:mt-3 sm:[&_h1]:mt-6"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
