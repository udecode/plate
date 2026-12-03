'use client';

import { cn } from 'cn';
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from 'lucide-react';
import {
  type Anchor,
  ContentSlice,
  type Descendant,
  editorCommands,
  ElementApi,
  NodeApi,
  type Range,
  RangeApi,
  txLocate,
} from 'platejs';
import type { ComboboxCompletion } from 'platejs/combobox/react';
import { MentionPlugin } from 'platejs/mention/react';
import {
  definePlugin,
  type EditableSiblingProps,
  type Editor,
  type EditorElementProps,
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorReadOnly,
} from 'platejs/react';
import * as React from 'react';
// oxlint-disable-next-line react-doctor/no-flush-sync -- Enter presses Send in the same keydown, so a form that reads its own state must have rendered the text first.
import { flushSync } from 'react-dom';

import { CommandArgumentPopover } from './command-argument-popover';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxDismiss,
  useInlineComboboxMatch,
  useInlineComboboxQuery,
} from './inline-combobox';
import { MentionElement, type MentionPreviewElement } from './mention';
import {
  type CommandArgument,
  formatPromptMention,
  matchParameterizedCommand,
  parsePromptMessage,
  type PromptEditorItem,
} from './prompt-message';

export {
  type CommandArgument,
  type PromptEditorItem,
  type PromptMessagePart,
  parsePromptMessage,
} from './prompt-message';

/** A context category offered in `PromptEditor`'s `@` menu (e.g. Files, Diffs, Docs, People). */
export type PromptContextSource = {
  icon?: React.ReactNode;
  id: string;
  items?: readonly PromptEditorItem[];
  label: string;
  search?: (
    query: string,
    signal: AbortSignal
  ) => Promise<readonly PromptEditorItem[]> | readonly PromptEditorItem[];
};

/** Encapsulated actions passed to a `PromptCommand`'s `onRun` handler. */
export type PromptCommandRunContext = {
  args: Record<string, string>;
  insertMention: (item: { label?: string; ref: string }) => void;
  insertText: (text: string) => void;
  message: string;
  setMessage: (next: string) => void;
};

/**
 * A `/` command offered in `PromptEditor`, optionally with typed Raycast-style
 * arguments. `onRun` runs synchronously inside the editor's command transaction,
 * so draft edits should use `context.insertMention`, `context.insertText`, or
 * `context.setMessage` rather than mutating controlled React state directly.
 */
export type PromptCommand = {
  arguments?: readonly CommandArgument[];
  description?: string;
  group?: string;
  icon?: React.ReactNode;
  keywords?: readonly string[];
  label: string;
  name: string;
  onRun: (context: PromptCommandRunContext) => void;
  shortcut?: string;
};

const FUNCTION_IDS = new WeakMap<(...args: never[]) => unknown, number>();
let nextFunctionId = 0;

const getFunctionId = (fn?: (...args: never[]) => unknown) => {
  if (!fn) return 'static';

  const existing = FUNCTION_IDS.get(fn);

  if (existing !== undefined) return String(existing);

  nextFunctionId += 1;
  FUNCTION_IDS.set(fn, nextFunctionId);

  return String(nextFunctionId);
};

const EMPTY_ITEMS: readonly PromptEditorItem[] = [];
const EMPTY_SOURCES: readonly PromptContextSource[] = [];
const EMPTY_COMMANDS: readonly PromptCommand[] = [];
const RECEIVE = 'prompt-editor-receive';
const DEFAULT_SEARCH_TIMEOUT_MS = 5000;

const isMention = (
  node: Descendant,
  mentionType: string
): node is Descendant & { ref: string; label?: string } =>
  ElementApi.isElementType(node, mentionType) && typeof node.ref === 'string';

const toMessage = (children: readonly Descendant[], mentionType: string) =>
  children
    .map((block) =>
      ElementApi.isElement(block)
        ? block.children
            .map((node) =>
              isMention(node, mentionType)
                ? formatPromptMention(node)
                : NodeApi.string(node)
            )
            .join('')
        : ''
    )
    .join('\n');

const toValue = (message: string, mentionType: string) =>
  message.split('\n').map((line) => {
    const children: Descendant[] = [];

    for (const part of parsePromptMessage(line)) {
      if (part.type === 'text') {
        children.push({ text: part.text });
      } else {
        const prev = children.at(-1);

        if (!prev || ElementApi.isElement(prev)) {
          children.push({ text: '' });
        }

        children.push({
          children: [{ text: '' }],
          ...(part.label.trim().length > 0 ? { label: part.label } : {}),
          ref: part.ref,
          type: mentionType,
        });
      }
    }

    const last = children.at(-1);

    if (!last || ElementApi.isElement(last)) {
      children.push({ text: '' });
    }

    return { children, type: 'paragraph' };
  });

const collectDocMentions = (
  nodes: readonly Descendant[],
  mentionType: string,
  out = new Set<string>()
) => {
  for (const node of nodes) {
    if (!ElementApi.isElement(node)) continue;
    if (isMention(node, mentionType)) {
      out.add(`${node.ref}\0${node.label ?? node.ref}`);
    } else {
      collectDocMentions(node.children, mentionType, out);
    }
  }

  return out;
};

const menuShowsMatch = (root: HTMLElement) => {
  const listboxId = root.getAttribute('aria-controls');

  if (!listboxId) return false;

  const listbox = root.ownerDocument.getElementById(listboxId);

  if (!listbox) return false;

  return (
    listbox.getAttribute('aria-busy') === 'true' ||
    Boolean(listbox.querySelector('[role="option"]'))
  );
};

/**
 * Presses the form's first enabled submit button. With `report`, the parent
 * renders the just-typed text before the click.
 */
const submitPromptForm = (editor: Editor, report?: () => void) => {
  const form = editor.api.dom.root()?.closest('form');

  if (!form) return;
  if (report) flushSync(report);

  const send = Array.from(form.elements).find(
    (control): control is HTMLButtonElement | HTMLInputElement =>
      (control instanceof HTMLButtonElement ||
        control instanceof HTMLInputElement) &&
      control.type === 'submit'
  );

  if (send && !send.disabled) send.click();
};

type PromptEditorCallbacks = {
  commands: readonly PromptCommand[];
  findChipItem: (ref: string) => PromptEditorItem | undefined;
  isKnownChip: (ref: string, label: string) => boolean;
  items: readonly PromptEditorItem[];
  loadChipPreview?: (
    element: MentionPreviewElement,
    signal: AbortSignal
  ) => Promise<React.ReactNode>;
  recordResolvedItems: (items: readonly PromptEditorItem[]) => void;
  searchTimeoutMs: number;
  sources: readonly PromptContextSource[];
};

const PromptEditorRuntimeContext =
  React.createContext<PromptEditorCallbacks | null>(null);

const PromptEditorPlugin = definePlugin('promptEditor', {
  initialState: (): {
    hasCommands: boolean;
    hasItems: boolean;
    isKnownChip: (ref: string, label: string) => boolean;
    report: () => void;
  } => ({
    hasCommands: false,
    hasItems: false,
    isKnownChip: () => false,
    report: () => {},
  }),
}).extend(({ editor, store }) => ({
  commands: ({ around }) => [
    // A chip pasted from another document keeps its id only when this field
    // offers the same item or already holds it in this draft.
    around(editorCommands.replaceSlice, ({ input, next }) => {
      const { isKnownChip } = store.get();
      const mentionType = editor.plugin(MentionPlugin).schema.type;
      const existingChips = collectDocMentions(
        editor.read.children(),
        mentionType
      );
      const keepKnownChips = (nodes: readonly Descendant[]): Descendant[] =>
        nodes.map((node) => {
          if (!ElementApi.isElement(node)) return node;
          if (!isMention(node, mentionType)) {
            return { ...node, children: keepKnownChips(node.children) };
          }

          const label = node.label ?? node.ref;
          const known =
            existingChips.has(`${node.ref}\0${label}`) ||
            isKnownChip(node.ref, label);

          return known ? node : { text: label };
        });

      return next({
        ...input,
        slice: ContentSlice.withContent(
          input.slice,
          keepKnownChips(input.slice.content),
          { open: 'preserve' }
        ),
      });
    }),
  ],
  shortcuts: {
    send: {
      keys: 'enter',
      handler: () => {
        const root = editor.api.dom.root();

        if (!root || menuShowsMatch(root)) return;

        submitPromptForm(editor, store.get().report);
      },
    },
  },
  update: ({ tx }) => ({
    setMessage: txLocate(false, (message: string) => {
      const hadSelection = tx.selection() !== null;

      tx.value.replace({
        children: toValue(message, editor.plugin(MentionPlugin).schema.type),
      });

      const end = tx.points.end([]);

      if (hadSelection && end) tx.selection.set(end);
    }),
  }),
}));

const MENTION_PREVIOUS_CHAR_PATTERN = /^$|^[\s"']$/;

const hasPromptItems = (editor: Editor) =>
  editor.plugin(PromptEditorPlugin).store.get('hasItems');

const hasPromptCommands = (editor: Editor) =>
  editor.plugin(PromptEditorPlugin).store.get('hasCommands');

function PromptMentionElement(props: EditorElementProps<typeof MentionPlugin>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const item = runtime?.findChipItem(props.element.ref);
  const hasPreview = Boolean(
    item?.preview ||
    item?.description ||
    item?.group ||
    runtime?.loadChipPreview
  );

  const removeChip = (close: () => void) => {
    close();
    if (editor.read.view.isReadOnly()) return;

    const path = editor.read.nodes.path(props.element);

    if (path) {
      editor.update((tx) => {
        tx.nodes.remove({ at: path });
      });
    }
    editor.api.dom.focus();
  };

  return (
    <MentionElement
      {...props}
      loadPreview={runtime?.loadChipPreview}
      renderPreview={
        hasPreview
          ? (element, { close }) => (
              <div className="flex flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    {item?.group ? (
                      <div className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                        {item.group}
                      </div>
                    ) : null}
                    <div className="truncate text-sm font-medium text-foreground">
                      {element.label ?? element.ref}
                    </div>
                  </div>
                  {readOnly ? null : (
                    <button
                      aria-label={`Remove ${element.label ?? element.ref}`}
                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                      type="button"
                      onClick={() => removeChip(close)}
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  )}
                </div>
                {item?.description ? (
                  <p className="text-xs [overflow-wrap:anywhere] break-words text-muted-foreground">
                    {item.description}
                  </p>
                ) : null}
                {item?.preview ? (
                  <pre className="max-h-36 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-xs whitespace-pre-wrap text-foreground">
                    {item.preview}
                  </pre>
                ) : null}
              </div>
            )
          : undefined
      }
    />
  );
}

type PendingPromptCommand = {
  anchor: Anchor<Range>;
  anchorRect: DOMRect;
  command: PromptCommand;
  inlineArg: string;
};

function PromptEditorCombobox({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const [drillState, setDrillState] = React.useState<{
    anchorKey: string;
    sourceId: string;
  } | null>(null);
  const activeSourceRef = React.useRef<string | null>(null);
  const [pendingCommand, setPendingCommand] =
    React.useState<PendingPromptCommand | null>(null);

  const pendingCommandRef = React.useRef<PendingPromptCommand | null>(null);

  React.useLayoutEffect(() => {
    pendingCommandRef.current = pendingCommand;
  });

  React.useEffect(
    () => () => {
      pendingCommandRef.current?.anchor.release();
    },
    []
  );

  const createCommandSelect = React.useCallback(
    (
      command: PromptCommand,
      args: Record<string, string> = {}
    ): ComboboxCompletion =>
      (tx) => {
        const mentionType = editor.plugin(MentionPlugin).schema.type;
        const context: PromptCommandRunContext = {
          args,
          insertMention: (item) => {
            tx.plugin(MentionPlugin).insert(item, { trailingSpace: true });
          },
          insertText: (text) => {
            tx.text.insert(text);
          },
          message: toMessage(tx.children(), mentionType),
          setMessage: (next) => {
            tx.value.replace({ children: toValue(next, mentionType) });
            const end = tx.points.end([]);

            if (end) tx.selection.set(end);
          },
        };

        // Discard any return value (e.g. from an async onRun) so combobox
        // completions never treat it as a rejected Promise or false rollback.
        command.onRun(context);
      },
    [editor]
  );

  const runParameterizedCommand = React.useCallback(
    (
      command: PromptCommand,
      args: Record<string, string>,
      deleteAnchor: Anchor<Range>
    ) => {
      const range = deleteAnchor.resolve(editor);

      deleteAnchor.release();
      if (!range || editor.read.view.isReadOnly()) return;

      editor.update({ history: 'new-batch' }, (tx) => {
        tx.text.delete({ at: range });
        tx.selection.set(RangeApi.start(range));
        createCommandSelect(command, args)(tx);
      });
      editor.api.dom.focus();
    },
    [createCommandSelect, editor]
  );

  const openParameterizedCommand = React.useCallback(
    (command: PromptCommand, matchRange: Range, inlineArg: string) => {
      const caretRect =
        editor.api.dom.resolveRangeRect(matchRange) ??
        editableRef.current?.getBoundingClientRect() ??
        new DOMRect(0, 0, 0, 0);
      const anchor = editor.anchor(matchRange, { deletion: 'drop' });

      pendingCommandRef.current?.anchor.release();
      setPendingCommand({ anchor, anchorRect: caretRect, command, inlineArg });
    },
    [editableRef, editor]
  );

  const cancelPendingCommand = React.useCallback(() => {
    pendingCommandRef.current?.anchor.release();
    setPendingCommand(null);
    editor.api.dom.focus();
  }, [editor]);

  return (
    <>
      <InlineCombobox
        editableRef={editableRef}
        trigger="@"
        triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
        triggerQuery={hasPromptItems}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && activeSourceRef.current) {
            setDrillState(null);

            return true;
          }

          return false;
        }}
      >
        <PromptEditorOptions
          activeSourceRef={activeSourceRef}
          drillState={drillState}
          setDrillState={setDrillState}
        />
      </InlineCombobox>

      <InlineCombobox
        editableRef={editableRef}
        maxQueryLength={200}
        trigger="/"
        triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
        triggerQuery={hasPromptCommands}
      >
        <PromptCommandOptions
          createCommandSelect={createCommandSelect}
          onOpenParameterized={openParameterizedCommand}
        />
      </InlineCombobox>

      {pendingCommand?.command.arguments ? (
        <CommandArgumentPopover
          anchorRect={pendingCommand.anchorRect}
          arguments={pendingCommand.command.arguments}
          description={pendingCommand.command.description}
          inlineArg={pendingCommand.inlineArg}
          open={true}
          title={pendingCommand.command.label}
          onCancel={cancelPendingCommand}
          onSubmit={(values) => {
            const current = pendingCommand;

            setPendingCommand(null);
            runParameterizedCommand(current.command, values, current.anchor);
          }}
        />
      ) : null}
    </>
  );
}

function PromptEditorOptions({
  activeSourceRef,
  drillState,
  setDrillState,
}: {
  activeSourceRef: React.RefObject<string | null>;
  drillState: { anchorKey: string; sourceId: string } | null;
  setDrillState: React.Dispatch<
    React.SetStateAction<{ anchorKey: string; sourceId: string } | null>
  >;
}) {
  const editor = useEditor();
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const items = runtime?.items ?? EMPTY_ITEMS;
  const sources = runtime?.sources ?? EMPTY_SOURCES;
  const searchTimeoutMs = runtime?.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const anchorKey = match
    ? `${match.range.anchor.path.join(',')}:${match.range.anchor.offset}`
    : '';
  const activeSourceId =
    drillState && drillState.anchorKey === anchorKey
      ? drillState.sourceId
      : null;

  React.useLayoutEffect(() => {
    activeSourceRef.current = activeSourceId;
  }, [activeSourceId, activeSourceRef]);

  const [asyncState, setAsyncState] = React.useState<{
    items: readonly PromptEditorItem[];
    scope: string;
  }>({ items: EMPTY_ITEMS, scope: '' });
  const searchSeqRef = React.useRef(0);
  const recordResolvedRef = React.useRef(runtime?.recordResolvedItems);

  React.useLayoutEffect(() => {
    recordResolvedRef.current = runtime?.recordResolvedItems;
  });

  const activeSources = React.useMemo(
    () =>
      activeSourceId
        ? sources.filter((source) => source.id === activeSourceId)
        : sources,
    [activeSourceId, sources]
  );

  const searchableSources = React.useMemo(
    () =>
      activeSources.filter(
        (
          source
        ): source is PromptContextSource & {
          search: NonNullable<PromptContextSource['search']>;
        } => typeof source.search === 'function'
      ),
    [activeSources]
  );
  const searchableSourcesRef = React.useRef(searchableSources);

  React.useLayoutEffect(() => {
    searchableSourcesRef.current = searchableSources;
  });

  const searchableSignature = searchableSources
    .map((source) => `${source.id}:${getFunctionId(source.search)}`)
    .join('\0');
  const searchScope = `${activeSourceId ?? ''}\0${query}\0${searchableSignature}`;
  const isSearching =
    searchableSources.length > 0 && asyncState.scope !== searchScope;
  const asyncItems =
    asyncState.scope === searchScope ? asyncState.items : EMPTY_ITEMS;

  React.useEffect(() => {
    const currentSources = searchableSourcesRef.current;

    if (currentSources.length === 0) {
      return undefined;
    }

    searchSeqRef.current += 1;
    const seq = searchSeqRef.current;
    let disposed = false;
    const controllers: AbortController[] = [];
    const timers: Array<ReturnType<typeof setTimeout>> = [];

    const runSource = (
      source: PromptContextSource & {
        search: NonNullable<PromptContextSource['search']>;
      }
    ): Promise<readonly PromptEditorItem[]> => {
      const controller = new AbortController();

      controllers.push(controller);

      return new Promise((resolve) => {
        let settled = false;
        const finish = (found: readonly PromptEditorItem[]) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(found);
        };
        const timer = setTimeout(() => {
          controller.abort();
          finish(EMPTY_ITEMS);
        }, searchTimeoutMs);

        timers.push(timer);

        Promise.resolve()
          .then(() => source.search(query, controller.signal))
          .then(
            (found) => {
              if (controller.signal.aborted || !Array.isArray(found)) {
                finish(EMPTY_ITEMS);

                return;
              }
              finish(
                found.map((item) => ({
                  ...item,
                  group: item.group ?? source.label,
                }))
              );
            },
            () => {
              finish(EMPTY_ITEMS);
            }
          );
      });
    };

    void Promise.all(currentSources.map(runSource)).then((batches) => {
      if (disposed || searchSeqRef.current !== seq) return;

      const collected = batches.flat();

      recordResolvedRef.current?.(collected);
      setAsyncState({ items: collected, scope: searchScope });
    });

    return () => {
      disposed = true;
      for (const timer of timers) clearTimeout(timer);
      for (const controller of controllers) controller.abort();
      searchSeqRef.current += 1;
    };
  }, [
    activeSourceId,
    query,
    searchScope,
    searchTimeoutMs,
    searchableSignature,
  ]);

  const clearPostTriggerQuery = React.useCallback(() => {
    if (!match || !match.query) return;

    const triggerStart = RangeApi.start(match.range);
    const queryStart = {
      offset: triggerStart.offset + match.trigger.length,
      path: triggerStart.path,
    };
    const queryEnd = RangeApi.end(match.range);

    editor.update({ history: 'skip' }, (tx) => {
      tx.text.delete({ at: { anchor: queryStart, focus: queryEnd } });
      tx.selection.set(queryStart);
    });
  }, [editor, match]);

  const combinedItems = React.useMemo(() => {
    const seen = new Set<string>();
    const merged: PromptEditorItem[] = [];
    const pushItem = (item: PromptEditorItem) => {
      if (seen.has(item.ref)) return;
      seen.add(item.ref);
      merged.push(item);
    };

    if (!activeSourceId) {
      for (const item of items) pushItem(item);
    }
    for (const source of activeSources) {
      for (const item of source.items ?? EMPTY_ITEMS) {
        pushItem({ ...item, group: item.group ?? source.label });
      }
    }
    if (searchableSources.length > 0) {
      for (const item of asyncItems) pushItem(item);
    }

    return merged;
  }, [
    activeSourceId,
    activeSources,
    asyncItems,
    items,
    searchableSources.length,
  ]);

  const options = React.useMemo(
    () =>
      rankOptions(
        combinedItems.map((item) => ({
          ...item,
          keywords: [
            item.ref,
            ...(item.description && item.description !== item.ref
              ? [item.description]
              : []),
            ...(item.group ? [item.group] : []),
            ...(item.keywords ?? []),
          ],
        })),
        query
      ).slice(0, 50),
    [combinedItems, query]
  );

  const activeSource = activeSourceId
    ? sources.find((source) => source.id === activeSourceId)
    : undefined;
  const showSourcePicker =
    !activeSource && sources.length > 1 && query.trim().length === 0;

  const groupedOptions = React.useMemo(() => {
    const hasGroups = options.some((item) => Boolean(item.group));

    if (!hasGroups || query.trim().length > 0 || activeSource) {
      return [{ group: undefined, items: options }];
    }

    const map = new Map<string, PromptEditorItem[]>();

    for (const item of options) {
      const key = item.group ?? '';
      const bucket = map.get(key) ?? [];

      bucket.push(item);
      map.set(key, bucket);
    }

    return Array.from(map.entries()).map(([group, groupItems]) => ({
      group: group || undefined,
      items: groupItems,
    }));
  }, [activeSource, options, query]);

  return (
    <InlineComboboxContent
      aria-busy={isSearching || undefined}
      className="my-1.5"
    >
      {activeSource ? (
        <div
          className="flex items-center gap-1 border-b px-2 py-1.5 text-xs"
          data-slot="prompt-source-breadcrumb"
        >
          <button
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            type="button"
            onClick={() => setDrillState(null)}
          >
            <ChevronLeftIcon className="size-3.5" />
            All sources
          </button>
          <span className="text-muted-foreground">/</span>
          <span className="font-medium text-foreground">
            {activeSource.label}
          </span>
        </div>
      ) : null}

      <InlineComboboxEmpty role={isSearching ? 'status' : undefined}>
        {isSearching ? 'Searching…' : 'No results'}
      </InlineComboboxEmpty>

      {showSourcePicker ? (
        <InlineComboboxGroup>
          <InlineComboboxGroupLabel>Sources</InlineComboboxGroupLabel>
          {sources.map((source) => (
            <InlineComboboxItem
              key={`source:${source.id}`}
              complete={false}
              data-source-id={source.id}
              onClick={() => {
                clearPostTriggerQuery();
                setDrillState({ anchorKey, sourceId: source.id });
              }}
            >
              {source.icon ? (
                <span className="me-2 shrink-0 text-muted-foreground">
                  {source.icon}
                </span>
              ) : null}
              <span className="truncate">{source.label}</span>
              <ChevronRightIcon className="ms-auto size-3.5 text-muted-foreground" />
            </InlineComboboxItem>
          ))}
        </InlineComboboxGroup>
      ) : null}

      {groupedOptions.map(({ group, items: groupItems }) => (
        <InlineComboboxGroup key={group ?? 'items'}>
          {group ? (
            <InlineComboboxGroupLabel>{group}</InlineComboboxGroupLabel>
          ) : null}
          {groupItems.map((item) => (
            <InlineComboboxItem
              key={item.ref}
              className="h-auto flex-col items-start gap-0 py-1"
              onSelect={(tx) => {
                tx.plugin(MentionPlugin).insert(
                  {
                    label: item.label,
                    ref: item.ref,
                  },
                  { trailingSpace: true }
                );
              }}
            >
              <span className="max-w-full truncate">{item.label}</span>
              {item.description ? (
                <span className="max-w-full truncate text-xs text-muted-foreground">
                  {item.description}
                </span>
              ) : null}
            </InlineComboboxItem>
          ))}
        </InlineComboboxGroup>
      ))}
    </InlineComboboxContent>
  );
}

function PromptCommandOptions({
  createCommandSelect,
  onOpenParameterized,
}: {
  createCommandSelect: (command: PromptCommand) => ComboboxCompletion;
  onOpenParameterized: (
    command: PromptCommand,
    matchRange: Range,
    inlineArg: string
  ) => void;
}) {
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const commands = runtime?.commands ?? EMPTY_COMMANDS;
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const dismiss = useInlineComboboxDismiss();

  const { inlineArg, matched } = React.useMemo(() => {
    const ranked = rankOptions(
      commands.map((command) => ({
        ...command,
        keywords: [command.name, ...(command.keywords ?? [])],
      })),
      query
    );

    if (ranked.length > 0) {
      return { inlineArg: '', matched: ranked };
    }

    const paramMatch = matchParameterizedCommand(query, commands);

    if (paramMatch) {
      return {
        inlineArg: paramMatch.inlineArg,
        matched: [paramMatch.command],
      };
    }

    return { inlineArg: '', matched: EMPTY_COMMANDS };
  }, [commands, query]);

  return (
    <InlineComboboxContent className="my-1.5">
      <InlineComboboxEmpty>No commands</InlineComboboxEmpty>
      <InlineComboboxGroup>
        {matched.map((command) => {
          const hasArgs = Boolean(command.arguments?.length);

          return (
            <InlineComboboxItem
              key={command.name}
              className="h-auto items-center gap-2 py-1.5"
              complete={!hasArgs}
              focusEditor={!hasArgs}
              onClick={
                hasArgs
                  ? () => {
                      if (!match) return;
                      const { range } = match;

                      dismiss();
                      onOpenParameterized(command, range, inlineArg);
                    }
                  : undefined
              }
              onSelect={hasArgs ? undefined : createCommandSelect(command)}
            >
              {command.icon ? (
                <span className="shrink-0 text-muted-foreground">
                  {command.icon}
                </span>
              ) : null}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium">{command.label}</span>
                  {command.arguments && command.arguments.length > 0 ? (
                    <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
                      {command.arguments.map((arg) => arg.name).join(' · ')}
                    </span>
                  ) : null}
                </div>
                {command.description ? (
                  <div className="truncate text-xs text-muted-foreground">
                    {command.description}
                  </div>
                ) : null}
              </div>
              {command.shortcut ? (
                <span
                  aria-hidden="true"
                  className="ms-auto shrink-0 font-mono text-xs text-muted-foreground"
                >
                  {command.shortcut}
                </span>
              ) : null}
            </InlineComboboxItem>
          );
        })}
      </InlineComboboxGroup>
    </InlineComboboxContent>
  );
}

/**
 * A message field for a chat form: a text area that also holds expandable `@`
 * context chips and parameterized `/` commands. Enter presses the form's Send
 * button, and the message is the typed text with each chip as
 * `<mention ref="…">label</mention>`.
 */
export function PromptEditor({
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  autoFocus,
  className,
  commands,
  disabled,
  enterKeyHint = 'send',
  id,
  items,
  loadChipPreview,
  name,
  placeholder,
  ref,
  searchTimeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  sources,
  value,
  onChange,
  onFiles,
  onKeyDown,
  onPaste,
}: {
  'aria-describedby'?: string;
  'aria-invalid'?: React.AriaAttributes['aria-invalid'];
  'aria-label'?: string;
  'aria-labelledby'?: string;
  /** Focuses the field on mount when it is not disabled. */
  autoFocus?: boolean;
  className?: string;
  /** Parameterized `/` commands offered in this composer. */
  commands?: readonly PromptCommand[];
  disabled?: boolean;
  /** Virtual keyboard action hint. Defaults to `'send'`. */
  enterKeyHint?: React.HTMLAttributes<HTMLDivElement>['enterKeyHint'];
  id?: string;
  /** What the `@` menu offers. Without `items` or `sources`, a typed `@` stays text. */
  items?: readonly PromptEditorItem[];
  /** Optional async loader for expandable chip preview popovers. */
  loadChipPreview?: (
    element: MentionPreviewElement,
    signal: AbortSignal
  ) => Promise<React.ReactNode>;
  /** The key the message takes in the form's `FormData`. */
  name?: string;
  placeholder?: string;
  ref?: React.Ref<{ focus: () => void }>;
  /** Timeout in ms for async `sources[].search` calls. Defaults to `5000`. */
  searchTimeoutMs?: number;
  /** Multi-source `@` context categories (e.g. Files, Diffs, Docs, People). */
  sources?: readonly PromptContextSource[];
  /** The message. A value other than the last one reported replaces the text. */
  value?: string;
  /** Called with the message after each change, and before Enter sends. */
  onChange?: (message: string) => void;
  /** Called with the files of a paste or a drop, which never enter the text. */
  onFiles?: (files: File[]) => void;
  /**
   * Runs after the `@` / `/` menus and the plain `Enter` send, which never
   * reaches it. Call `event.preventDefault()` to claim a key such as `ArrowUp`
   * or `Backspace`; guard IME events with
   * `event.nativeEvent.isComposing || event.keyCode === 229`.
   *
   * `Ctrl+Enter`, `Meta+Enter`, and `Alt+Enter` reach it after the parent's
   * `value` holds the just-typed text, unless the `@` / `/` menu shows a match.
   * Call `event.preventDefault()` to claim one (for example to steer a running
   * reply); otherwise the form submits once, like a plain `Enter`.
   */
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  /**
   * Runs synchronously before `onFiles` and editor paste when the field is not
   * disabled. Call `event.preventDefault()` to claim large plain-text pastes
   * (e.g. folding them into attachment files) or custom clipboard payloads.
   */
  onPaste?: React.ClipboardEventHandler<HTMLDivElement>;
}) {
  const editor = useCreateEditor(
    {
      plugins: [
        MentionPlugin.configure({
          component: PromptMentionElement,
          slots: { afterEditable: PromptEditorCombobox },
        }),
        PromptEditorPlugin,
      ],
      initialValue: ({ editor: created }) =>
        toValue(value ?? '', created.plugin(MentionPlugin).schema.type),
    },
    []
  );
  const prompt = editor.plugin(PromptEditorPlugin);
  const mentionType = editor.plugin(MentionPlugin).schema.type;
  const [dragOver, setDragOver] = React.useState(false);
  const reported = React.useRef(value ?? '');
  const autoFocusOnMount = React.useRef(Boolean(autoFocus && !disabled));
  // Bounded ref cache of async search hits, cleared whenever `sources` changes.
  const resolvedItemsRef = React.useRef(new Map<string, PromptEditorItem>());
  const [, renderAgain] = React.useReducer((count: number) => count + 1, 0);

  const sourcesSignature = (sources ?? EMPTY_SOURCES)
    .map(
      (source) =>
        `${source.id}:${getFunctionId(source.search)}:${(source.items ?? EMPTY_ITEMS).map((item) => `${item.ref}=${item.label}`).join(',')}`
    )
    .join('\0');

  React.useLayoutEffect(() => {
    resolvedItemsRef.current.clear();
  }, [sourcesSignature]);

  const staticCatalogMap = React.useMemo(() => {
    const map = new Map<string, PromptEditorItem>();

    for (const item of items ?? EMPTY_ITEMS) {
      map.set(item.ref, item);
    }
    for (const source of sources ?? EMPTY_SOURCES) {
      for (const item of source.items ?? EMPTY_ITEMS) {
        if (!map.has(item.ref)) {
          map.set(item.ref, { ...item, group: item.group ?? source.label });
        }
      }
    }

    return map;
  }, [items, sources]);

  const runtimeCallbacks = React.useMemo<PromptEditorCallbacks>(
    () => ({
      commands: commands ?? EMPTY_COMMANDS,
      findChipItem: (chipRef) =>
        staticCatalogMap.get(chipRef) ?? resolvedItemsRef.current.get(chipRef),
      isKnownChip: (chipRef, chipLabel) => {
        const hit =
          staticCatalogMap.get(chipRef) ??
          resolvedItemsRef.current.get(chipRef);

        return Boolean(hit && hit.label === chipLabel);
      },
      items: items ?? EMPTY_ITEMS,
      loadChipPreview,
      recordResolvedItems: (resolved) => {
        for (const item of resolved) {
          if (resolvedItemsRef.current.size > 500) {
            const oldest = resolvedItemsRef.current.keys().next().value;

            if (oldest !== undefined) resolvedItemsRef.current.delete(oldest);
          }
          resolvedItemsRef.current.set(item.ref, item);
        }
      },
      searchTimeoutMs,
      sources: sources ?? EMPTY_SOURCES,
    }),
    [
      commands,
      items,
      loadChipPreview,
      searchTimeoutMs,
      sources,
      staticCatalogMap,
    ]
  );

  const report = () => {
    const message = toMessage(editor.read.children(), mentionType);

    reported.current = message;
    onChange?.(message);
    if (value !== undefined) renderAgain();
  };
  const reportRef = React.useRef(report);
  // A modified Enter renders the parent with flushSync, then calls the
  // onKeyDown of that render, whose closure holds the just-typed text.
  const onKeyDownRef = React.useRef(onKeyDown);

  React.useImperativeHandle(
    ref,
    () => ({ focus: () => editor.api.dom.focus() }),
    [editor]
  );

  React.useLayoutEffect(() => {
    reportRef.current = report;
    onKeyDownRef.current = onKeyDown;
  });

  React.useLayoutEffect(() => {
    prompt.store.set({ report: () => reportRef.current() });
  }, [prompt]);

  React.useLayoutEffect(() => {
    prompt.store.set({
      hasCommands: Boolean(commands?.length),
      hasItems: Boolean(items?.length || sources?.length),
      isKnownChip: runtimeCallbacks.isKnownChip,
    });
  }, [commands, items, prompt, runtimeCallbacks.isKnownChip, sources]);

  React.useLayoutEffect(() => {
    if (value === undefined || value === reported.current) return;

    reported.current = value;
    prompt.update({ history: 'skip', tags: RECEIVE }).setMessage(value);
  });

  React.useEffect(() => {
    if (autoFocusOnMount.current) editor.api.dom.focus();
  }, [editor]);

  React.useEffect(() => {
    const form = editor.api.dom.root()?.closest('form');

    if (!form) return undefined;

    const view = form.ownerDocument.defaultView;
    const onFormData = (event: FormDataEvent) => {
      if (name) {
        event.formData.set(
          name,
          toMessage(editor.read.children(), mentionType)
        );
      }
    };
    const onReset = (event: Event) => {
      if (event.target !== form || event.defaultPrevented) return;

      prompt.update({ history: 'skip' }).setMessage('');
    };
    const onSubmit = () => {
      editor.api.react.settleInput();
      flushSync(prompt.store.get().report);
    };

    form.addEventListener('formdata', onFormData);
    form.addEventListener('submit', onSubmit, true);
    view?.addEventListener('reset', onReset);

    return () => {
      form.removeEventListener('formdata', onFormData);
      form.removeEventListener('submit', onSubmit, true);
      view?.removeEventListener('reset', onReset);
    };
  }, [editor, mentionType, name, prompt]);

  const showDragOver = dragOver && Boolean(onFiles) && !disabled;

  return (
    <PromptEditorRuntimeContext value={runtimeCallbacks}>
      <EditorRoot
        editor={editor}
        onValueChange={({ commit }) => {
          if (!commit.tags.includes(RECEIVE)) report();
        }}
      >
        <EditorContent
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className={cn(
            'max-h-48 min-h-16 w-full min-w-0 flex-1 cursor-text overflow-y-auto px-3 py-3 text-base outline-none md:text-sm',
            'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
            'data-drag-over:bg-accent/40 data-drag-over:ring-1 data-drag-over:ring-inset data-drag-over:ring-ring',
            '**:data-editor-drop-cursor:z-20 **:data-editor-drop-cursor:rounded-full **:data-editor-drop-cursor:bg-editor-primary',
            '**:data-editor-placeholder:text-muted-foreground **:data-editor-placeholder:opacity-100!',
            className
          )}
          data-drag-over={showDragOver ? 'true' : undefined}
          data-slot="input-group-control"
          disabled={disabled}
          enterKeyHint={enterKeyHint}
          id={id}
          placeholder={placeholder}
          onDragLeave={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget as Node | null)
            ) {
              setDragOver(false);
            }

            return undefined;
          }}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) {
              return undefined;
            }
            if (!disabled) {
              event.preventDefault();
              if (onFiles) setDragOver(true);
            }

            return true;
          }}
          onDrop={(event) => {
            setDragOver(false);
            const files = Array.from(event.dataTransfer.files);

            if (files.length === 0) return undefined;

            const alreadyHandled = event.defaultPrevented;

            event.preventDefault();
            if (onFiles && !disabled && !alreadyHandled) {
              // A host's document drop listener would add the files again.
              event.stopPropagation();
              onFiles(files);
            }

            return true;
          }}
          onKeyDown={(event) => {
            const isComposing =
              // oxlint-disable-next-line typescript/no-deprecated -- WebKit sends the IME confirmation Enter after compositionend with only this code.
              event.nativeEvent.isComposing || event.keyCode === 229;
            const isModifiedEnter =
              !disabled &&
              !editor.read.view.isReadOnly() &&
              !isComposing &&
              event.key === 'Enter' &&
              !event.shiftKey &&
              (event.ctrlKey || event.metaKey || event.altKey);

            if (!isModifiedEnter) {
              if (!onKeyDown) return undefined;

              onKeyDown(event);

              return event.isDefaultPrevented() || undefined;
            }

            const root = editor.api.dom.root();

            if (root && menuShowsMatch(root)) {
              event.preventDefault();
              event.stopPropagation();

              return true;
            }

            editor.api.react.settleInput();
            flushSync(prompt.store.get().report);
            onKeyDownRef.current?.(event);

            if (
              event.isDefaultPrevented() ||
              event.nativeEvent.defaultPrevented
            ) {
              event.stopPropagation();

              return true;
            }

            event.preventDefault();
            event.stopPropagation();
            submitPromptForm(editor);

            return true;
          }}
          onPaste={(event) => {
            if (!disabled) {
              onPaste?.(event);
              if (
                event.isDefaultPrevented() ||
                event.nativeEvent.defaultPrevented
              ) {
                return true;
              }
            }

            const files = Array.from(event.clipboardData.files);

            if (files.length === 0) return false;

            const alreadyHandled =
              event.isDefaultPrevented() || event.nativeEvent.defaultPrevented;

            event.preventDefault();
            if (!disabled && !alreadyHandled) onFiles?.(files);

            return true;
          }}
        />
      </EditorRoot>
    </PromptEditorRuntimeContext>
  );
}
