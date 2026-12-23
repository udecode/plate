'use client';

import { cn } from 'cn';
import { LinkIcon } from 'lucide-react';
import { isTextNode } from 'platejs';
import { EditorRoot, LinkPlugin, useCreateEditor } from 'platejs/react';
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
  const parsed = editor.plugin(LinkPlugin).api.parseDraft(draft?.url ?? '');

  const selectedLink = () => {
    const selection = editor.read.selection();

    return selection
      ? editor.read.nodes.above({ at: selection, type: LinkPlugin })
      : undefined;
  };

  const selectLinkTarget = () => {
    const link = selectedLink();

    if (link) {
      const range = editor.read.ranges.get(link[1]);

      if (range) editor.update.selection.set(range);

      return;
    }

    const { phrase } = suggestedLink;
    const entry = editor.read.nodes.find({
      at: [],
      match: (node) => isTextNode(node) && node.text.includes(phrase),
    });

    if (!entry || !isTextNode(entry[0])) return;

    const [{ text }, path] = entry;
    const start = text.indexOf(phrase);

    editor.update.selection.set({
      anchor: { offset: start, path },
      focus: { offset: start + phrase.length, path },
    });
  };

  const openDraft = () => {
    const suggested = !editor.read.selection.isExpanded();

    if (suggested) selectLinkTarget();
    // The selection is painted only when the editor itself loses focus to a
    // marked control, so focus it before the URL field takes over.
    editor.api.dom.focus();

    const selection = editor.read.selection();

    if (selection) {
      editor.api.dom.scrollIntoView(selection.focus, {
        scrollMode: 'if-needed',
      });
    }
    setDraft({
      phrase: selection ? editor.read.text.string(selection) : '',
      suggested,
      url: selectedLink()?.[0].url ?? suggestedLink.url,
    });
  };

  const cancelDraft = () => {
    if (draft?.suggested) editor.update.selection.collapse({ edge: 'end' });
    editor.api.dom.focus();
  };

  const applyDraft = (event: React.SubmitEvent) => {
    event.preventDefault();

    if (!parsed.ok) return;

    editor.update((tx) => {
      tx.plugin(LinkPlugin).upsert({ url: parsed.url });

      const selection = tx.selection();
      const link =
        selection && tx.nodes.above({ at: selection, type: LinkPlugin });
      const after = link && tx.points.after(link[1]);

      if (after) tx.selection.set(after);
    });
    editor.api.dom.focus();
  };

  const reset = () => {
    editor.update((tx) => {
      tx.value.replace({ children: inactiveSelectionValue });
    });
    setEdited(false);
  };

  return (
    <EditorRoot editor={editor} onValueChange={() => setEdited(true)}>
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
