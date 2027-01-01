'use client';

import {
  type Anchor,
  blockOf,
  codeIsActive,
  definePlugin,
  findAbove,
  hasPlugin,
  InsertText,
  isCollapsed,
  isTextNode,
  marksAt,
  override,
  pluginElementType,
  pluginStoreFacet,
  provide,
  rangeOf,
  selectionOf,
  setMark,
  textOf,
} from 'platejs';
import { resolveRangeRect } from 'platejs/dom';
import {
  type Editor,
  slotView,
  type SlotProps,
  useEditor,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  useInlineComboboxDismiss,
} from './inline-combobox';
import { lazyComponent } from './lazy-component';
import type { ImageFallback, SlashItem, SlashMenuItem } from './slash-commands';

export const SLASH_KEY = 'slashCommand';
const BLOCKING_MARKS = [
  ...['bold', 'code', 'fontFamily', 'fontSize', 'highlight', 'italic', 'kbd'],
  ...['script', 'strikethrough', 'sub', 'subscript', 'sup', 'superscript'],
  'underline',
];

export const isNotInCode = (editor: Editor) => {
  const range = rangeOf(selectionOf(editor));
  if (
    range &&
    hasPlugin(editor, 'codeBlock') &&
    findAbove(editor, pluginElementType(editor, 'codeBlock'), range.anchor)
  ) {
    return false;
  }
  return !hasPlugin(editor, 'code') || !codeIsActive(editor);
};

/**
 * Whether typing `/` should open the slash menu: not in code, and not while
 * the caret carries a non-color formatting mark, where `/` is usually prose
 * (`and/or`). Color marks stay eligible so colored blocks can recolor or reset
 * via `/red` or `/default`.
 */
export const canTriggerSlash = (editor: Editor) => {
  if (!isNotInCode(editor)) return false;
  const range = rangeOf(selectionOf(editor));
  const marks = range ? marksAt(editor.state, range.anchor) : null;

  return !marks || !BLOCKING_MARKS.some((key) => Boolean(marks[key]));
};

function DismissSlash() {
  const dismiss = useInlineComboboxDismiss();
  React.useEffect(() => {
    dismiss();
  }, [dismiss]);
  return null;
}

let loadedSlash: typeof import('./slash') | null = null;

const SlashOptions = lazyComponent(
  async () => {
    const mod = await import('./slash');
    loadedSlash = mod;
    return { default: mod.SlashOptions };
  },
  {
    failed: DismissSlash,
    fallback: () => (
      <InlineComboboxContent aria-busy="true">
        <InlineComboboxEmpty role="status">
          Loading commands...
        </InlineComboboxEmpty>
      </InlineComboboxContent>
    ),
  }
);
const LazySlashDialogs = lazyComponent(async () => {
  const mod = await import('./slash');
  loadedSlash = mod;
  return { default: mod.SlashDialogs };
});

function SlashDialogs(
  props: React.ComponentProps<typeof LazySlashDialogs>
): React.ReactElement {
  const [Dialogs] = React.useState(
    () => loadedSlash?.SlashDialogs ?? LazySlashDialogs
  );
  return <Dialogs {...props} />;
}

export type PendingSlashCommand = {
  anchor: Anchor;
  anchorRect: DOMRect;
  inlineArg: string;
  item: SlashMenuItem;
};

export function SlashCombobox(slotProps: SlotProps): React.ReactElement {
  const { mounted } = slotProps;
  const editor = useEditor();
  const editableRef = React.useMemo(
    () => ({ current: (mounted?.host as HTMLDivElement | undefined) ?? null }),
    [mounted]
  );
  const hasFallback = useViewStore(
    SlashPlugin,
    (state) => !!state.imageFallback
  );
  const [pending, setPending] = React.useState<PendingSlashCommand | null>(
    null
  );
  const [ready, setReady] = React.useState(false);

  return (
    <>
      <InlineCombobox
        deferPick
        editableRef={editableRef}
        loading={!ready}
        maxQueryLength={200}
        trigger="/"
        triggerQuery={canTriggerSlash}
      >
        <SlashOptions
          {...slotProps}
          onReady={setReady}
          onArguments={(chosen, range, inlineArg) =>
            setPending({
              anchor: editor.doc.anchor(range),
              anchorRect:
                resolveRangeRect(editor, range) ??
                mounted?.host.getBoundingClientRect() ??
                new DOMRect(),
              inlineArg,
              item: chosen,
            })
          }
        />
      </InlineCombobox>

      {(pending || hasFallback) && (
        <SlashDialogs
          {...slotProps}
          pending={pending}
          onClose={() => setPending(null)}
        />
      )}
    </>
  );
}

const SlashPluginBase = definePlugin({
  key: SLASH_KEY,
  build: () => [
    provide(pluginStoreFacet, {
      key: SLASH_KEY,
      initialState: (): { items: readonly SlashItem[] } => ({
        items: [],
      }),
      initialViewState: (): { imageFallback: ImageFallback | null } => ({
        imageFallback: null,
      }),
    }),
    slotView('afterEditable', SlashCombobox),
    override(InsertText, ({ input, next, tx }) => {
      const range = rangeOf(tx.state.selection);
      const block =
        input === '/' && range && isCollapsed(range)
          ? blockOf(tx, range.anchor)
          : null;
      const isCode =
        hasPlugin(tx, 'codeBlock') &&
        block?.node.type === pluginElementType(tx, 'codeBlock');
      // Clear lingering formatting marks (for example after Cmd+A + Backspace)
      // when `/` starts an empty block, while keeping non-empty prose like
      // `**and/**` formatted and closed. Collaboration marks such as `comment`
      // stay, so that `/` also works in Suggesting mode.
      if (
        range &&
        block &&
        !isCode &&
        block.node.children.every(isTextNode) &&
        textOf(tx, block.key) === ''
      ) {
        const marks = marksAt(tx.state, range.anchor);
        for (const key of [...BLOCKING_MARKS, 'backgroundColor', 'color']) {
          if (marks[key]) setMark(tx, key, null);
        }
      }

      return next();
    }),
  ],
});

export const SlashPlugin = SlashPluginBase as typeof SlashPluginBase & {
  readonly __store?: { items: readonly SlashItem[] };
  readonly __viewStore?: { imageFallback: ImageFallback | null };
};

export const SlashKit = [SlashPlugin];
