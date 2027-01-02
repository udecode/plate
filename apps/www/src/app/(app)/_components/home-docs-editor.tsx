'use client';

import {
  definePlugin,
  deleteRange,
  type Editor,
  hasPlugin,
  insertText,
  lifecycleFacet,
  provide,
  span,
} from 'platejs';
import {
  authoredChanges,
  AuthoredPlugin,
  authoredPropose,
} from 'platejs/authored';
import { LintPlugin, lintRun } from 'platejs/labs/lint';

import { cn } from '@/lib/utils';
import { RichTextEditor } from '@/registry/blocks/editor-ai/components/editor/rich-text-editor';
import { LintKit } from '@/registry/components/editor/lint';

import {
  HOME_DOCS_RETENTION_PROPOSAL,
  HOME_USERS,
  homeDocsComments,
  homeDocsValue,
} from './home-content';
import { HOME_DOCS_LINT_RULES } from './home-docs-lint-rules';
import { MayaPresence } from './home-docs-presence';

export function seedHomeDocsSuggestion(editor: Editor) {
  if (!hasPlugin(editor, 'authored')) return;
  const { authorId, blockIndex, newText, offset, oldText, reason } =
    HOME_DOCS_RETENTION_PROPOSAL;
  const at = editor.doc.point([blockIndex, 0], 0);
  if (
    !at ||
    authoredChanges(editor).some((change) => change.data?.reason === reason)
  ) {
    return;
  }
  const from = at.pos + offset;
  authoredPropose(
    editor,
    (tx) => {
      insertText(tx, newText, span(from + oldText.length));
      deleteRange(tx, span(from, from + oldText.length));
    },
    {
      data: { authorId, reason },
      save: false,
    }
  );
}

const HomeDocsInitPlugin = definePlugin({
  build: () => [
    provide(lifecycleFacet, {
      key: 'home_docs_init',
      mount: ({ editor }) => {
        seedHomeDocsSuggestion(editor);
        if (hasPlugin(editor, LintPlugin)) {
          lintRun(editor, HOME_DOCS_LINT_RULES);
        }
        return () => undefined;
      },
    }),
  ],
  key: 'home_docs_init',
});

const HOME_DOCS_PLUGINS = [
  AuthoredPlugin.configure({ insertAfterDelete: true }),
  ...LintKit,
  HomeDocsInitPlugin,
] as const;

/**
 * The one live editor on the home page. `compact` is the bento tile: no fixed
 * toolbar and tighter type. The same instance grows into the full stage.
 */
export function HomeDocsEditor({ compact }: { compact: boolean }) {
  return (
    <RichTextEditor
      compact={compact}
      editorAriaLabel="Docs editor"
      editorClassName={cn(
        '[&_h1]:mt-0',
        // The sm+ start padding clears the 22px block gutter plus the -8px
        // locked-block margin on §8.4; mobile uses the inline corner lock icon.
        compact
          ? 'ps-5 pe-4 pt-4 pb-12 text-base sm:ps-8 sm:pe-3 sm:text-sm [&_h1]:text-[1.25rem] [&_h1]:leading-7 [&_h2]:mt-4 [&_h2]:text-base'
          : 'ps-5 pe-4 pt-6 pb-16 sm:ps-[max(2.25rem,calc(50%-470px))] sm:pe-6 sm:pt-8'
      )}
      editorVariant="none"
      enableBlockLock
      floatingDiscussion
      frameClassName={cn(
        // Keep scrolled-to lines clear of the resting bottom fade.
        '[&_[data-slot=editor-container]]:scroll-pb-14',
        // Hide the bento tile scrollbar so classic Windows/Linux scrollbars
        // never steal width from the heading and margin cards.
        compact && '[&_[data-slot=editor-container]]:no-scrollbar',
        // Phones have no room for the font picker's fixed width.
        'max-sm:[&_[data-slot=fixed-toolbar]_[aria-label^="Font:"]]:w-auto',
        // The tile keeps one reply box, on the comment thread.
        compact &&
          '[&_[data-comment-excerpt]]:hidden [&_[data-slot=fixed-toolbar]]:hidden [&_[data-suggestion-review]_.mb-4]:mb-0 [&_[data-suggestion-review]_[data-slot=comment-composer]]:hidden',
        // The tile's margin column is narrow, so both the AI card and comment
        // thread drop their avatar indent and rationale box to stay aligned
        // above the fold. On short screens the thread also drops reply #2.
        compact &&
          '[&_[data-comment-message]>div:last-of-type]:ps-0 [&_[data-comment-message]>div:last-of-type>.bg-muted]:hidden [&_[data-suggestion-review]>div]:ps-0 [&_[data-slot=suggestion-reason]]:hidden [@media(max-height:1000px)]:[&_[data-comment-thread]>div:nth-of-type(n+2)]:hidden',
        // Keep compact tile tables readable without splitting words mid-word
        // beside the margin column; narrower panes scroll inside the table.
        compact &&
          '[&_:is(td,th)]:px-2 [&_:is(td,th)]:py-1.5 [&_:is(td,th)]:text-[13px] [&_table]:min-w-[252px]'
      )}
      initialComments={homeDocsComments}
      initialUsers={HOME_USERS}
      initialValue={homeDocsValue}
      plugins={HOME_DOCS_PLUGINS}
      presenceSlot={({ container }) => (
        <MayaPresence compact={compact} container={container} />
      )}
      showSettings={false}
    />
  );
}
