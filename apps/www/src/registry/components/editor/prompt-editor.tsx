'use client';

import { cn } from 'cn';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PencilIcon,
  PinIcon,
  QuoteIcon,
  XIcon,
} from 'lucide-react';
import {
  type Anchor,
  type Descendant,
  type Editor as BaseEditor,
  HtmlPlugin,
  type Point,
  property,
  type Range,
  isElementNode,
  isElementType,
  isTextNode,
  nodeText,
  pathEquals,
  pathNext,
  pathParent,
  pathPrevious,
  rangeEnd,
  rangeIsCollapsed,
  rangeStart,
  childrenGet,
  focusEditor,
  getEditorRootElement,
  htmlParseSlice,
  nodesBlock,
  nodesGet,
  nodesInsert,
  nodesIsEmpty,
  nodesPath,
  nodesRemove,
  nodesSet,
  pointsAfter,
  pointsEnd,
  pointsStart,
  resolveRangeRect,
  selectionGet,
  selectionIsAtBlockEnd,
  selectionIsCollapsed,
  selectionSet,
  settleInput,
  textDelete,
  textInsert,
  valueReplace,
  dataTransferFormatFacet,
  decorationFacet,
  getPluginStore,
  type Path,
  pluginElementType,
  pluginStoreFacet,
  provide,
  schemaContribution,
  type StateStore,
} from 'platejs';
import {
  classifyPromptChipKind,
  createPromptHistoryState,
  extractPromptSlots,
  isCurrencySkillQuery,
  navigatePromptHistory,
  type PromptDraftSnapshot,
  type PromptHistoryState,
  type PromptSlotSpec,
} from 'platejs/ai/prompt';
import {
  type CopilotCompleteOptions,
  CopilotPlugin,
  copilotAccept,
  copilotAcceptNextWord,
  copilotReject,
  copilotStop,
  copilotTriggerSuggestion,
} from 'platejs/ai/react';
import { isComposingKeyEvent } from 'platejs/dom';
import { MentionPlugin, mentionInsert } from 'platejs/mention';
import {
  PROMPT_EDITOR_RECEIVE_TAG,
  PromptEditorPlugin,
  promptEditorIsTriggerActive,
  promptEditorMessage,
  promptEditorSyncValue,
  promptEditorSetMessage,
} from 'platejs/prompt-editor';
import {
  type ComboboxCompletion,
  toReactPlugin,
  definePlugin,
  type EditableSiblingProps,
  type Editor,
  type EditorElementProps,
  EditorContent,
  EditorElement,
  EditorRoot,
  overlays,
  useCreateEditor,
  useEditor,
  useEditorReadOnly,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';
// oxlint-disable-next-line react-doctor/no-flush-sync -- Enter presses Send in the same keydown, so a form that reads its own state must have rendered the text first.
import { flushSync } from 'react-dom';

import { CommandArgumentPopover } from './command-argument-popover';
import {
  type CommandArgument,
  matchParameterizedCommand,
} from './command-arguments';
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
import {
  handleMentionSubmenuKeyDown,
  MentionElement,
  type MentionPreviewElement,
} from './mention';
import {
  findPromptCiteSourceAnchor,
  PromptCiteCommentPopover,
  type PromptCiteSourceAnchor,
} from './prompt-cite';
import {
  isOffsetInCodeContext,
  scanPromptMarkdownSegment,
} from './prompt-markdown-reveal';
import {
  formatPromptCite,
  formatPromptMention,
  isPromptCite,
  parsePromptMessage,
  type PromptCite,
  type PromptEditorItem,
  promptCiteLabel,
  withPromptCiteComment,
} from './prompt-message';

/** Imperative ref handle exposed by `PromptEditor`. */
export type PromptEditorHandle = {
  cite: (
    cite: PromptCite,
    options?: {
      openComment?: boolean;
      sourceAnchor?: PromptCiteSourceAnchor;
    }
  ) => boolean;
  focus: () => void;
  insertMention: (
    item: { label?: string; ref: string },
    options?: { focus?: boolean; trailingSpace?: boolean }
  ) => boolean;
  /**
   * Inserts plain text at the caret (or the end), spacing it from prior text.
   * `typed` focuses and inserts through the typing path, so `$` / `@` / `#` /
   * `/` open their menus.
   */
  insertText: (
    text: string,
    options?: { focus?: boolean; typed?: boolean }
  ) => boolean;
};

/** Context passed to a `PromptEditor` inline ghost-text completion provider. */
export type PromptCompletionContext = Readonly<{
  /** Full prompt message with `<mention>` tags. */
  message: string;
  /** Prompt text (with `<mention>` tags) before the caret. */
  prefix: string;
  /** Aborted when the user edits, moves the caret, blurs, or starts a newer request. */
  signal: AbortSignal;
  /** Prompt text (with `<mention>` tags) after the caret. */
  suffix: string;
}>;

/** Return value of a `PromptEditor` inline ghost-text completion provider. */
export type PromptCompletionResult =
  | AsyncIterable<string>
  | Promise<AsyncIterable<string> | string | null | undefined>
  | string
  | null
  | undefined;

/** Inline ghost-text completion function for `PromptEditor`. */
export type PromptCompletionProvider = (
  context: PromptCompletionContext
) => PromptCompletionResult;

/** A `$` skill or pinnable Custom Mode offered in `PromptEditor`. */
export type PromptSkill = {
  description?: string;
  group?: string;
  icon?: React.ReactNode;
  keywords?: readonly string[];
  label: string;
  name: string;
  template?: string;
};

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
type PromptCommandRunContext = {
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
const EMPTY_SKILLS: readonly PromptSkill[] = [];
const EMPTY_SLOTS: readonly PromptSlotSpec[] = [];
const EMPTY_PINNED_SKILLS: readonly string[] = [];
const DEFAULT_COMPLETION_DEBOUNCE_MS = 300;
const DEFAULT_SEARCH_TIMEOUT_MS = 5000;
const REF_QUERY_PATTERN = /[a-zA-Z0-9._:/-]/;
const FENCE_LINE_RE = /^\s{0,3}(`{3,}|~{3,})/;

const fenceStatesCache = new WeakMap<
  readonly Descendant[],
  readonly boolean[]
>();

const getBlockFenceStates = (
  children: readonly Descendant[]
): readonly boolean[] => {
  const cached = fenceStatesCache.get(children);

  if (cached) return cached;

  const states: boolean[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const block of children) {
    states.push(inFence);
    const lineText = nodeText(block);
    const match = FENCE_LINE_RE.exec(lineText);

    if (match?.[1]) {
      const marker = match[1];
      const ch = marker[0] ?? '';

      if (!inFence) {
        inFence = true;
        fenceChar = ch;
        fenceLen = marker.length;
      } else if (
        ch === fenceChar &&
        marker.length >= fenceLen &&
        lineText.slice((match.index ?? 0) + marker.length).trim().length === 0
      ) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }

  fenceStatesCache.set(children, states);

  return states;
};

const isSelectionInCodeContext = (editor: BaseEditor): boolean => {
  const sel = selectionGet(editor);

  if (!sel || !rangeIsCollapsed(sel)) return false;

  const blockIndex = sel.anchor.path[0] ?? 0;
  const children = childrenGet(editor);
  const lines = children.map((block) => nodeText(block));
  const block = children[blockIndex];

  if (!block || !isElementNode(block)) return false;

  const childIndex = sel.anchor.path[1] ?? 0;
  let offsetInBlock = 0;

  for (let i = 0; i < childIndex && i < block.children.length; i += 1) {
    offsetInBlock += nodeText(block.children[i]).length;
  }
  offsetInBlock += sel.anchor.offset;

  return isOffsetInCodeContext(lines, blockIndex, offsetInBlock);
};

const PROMPT_CITE_TYPE = 'promptCite' as const;
let citeKeyCounter = 0;
const nextCiteKey = () => {
  citeKeyCounter += 1;

  return `cite-${citeKeyCounter}`;
};

const isMention = (
  node: Descendant,
  mentionType: string
): node is Descendant & { ref: string; label?: string } =>
  isElementType(node, mentionType) && typeof node.ref === 'string';

const isCiteNode = (
  node: Descendant
): node is Descendant & { cite: PromptCite; citeKey: string } =>
  isElementType(node, PROMPT_CITE_TYPE) && isPromptCite(node.cite);

const serializePromptNode = (node: Descendant, mentionType: string) => {
  if (isMention(node, mentionType)) return formatPromptMention(node);
  if (isCiteNode(node)) return formatPromptCite(node.cite);

  return nodeText(node);
};

const serializePromptNodeCompact = (node: Descendant, mentionType: string) => {
  if (isCiteNode(node)) return `[Cite: ${promptCiteLabel(node.cite, 48)}]`;

  return serializePromptNode(node, mentionType);
};

const toMessage = (children: readonly Descendant[], mentionType: string) =>
  children
    .map((block) =>
      isElementNode(block)
        ? block.children
            .map((node) => serializePromptNode(node, mentionType))
            .join('')
        : ''
    )
    .join('\n');

const splitPromptMessageAtPoint = (
  children: readonly Descendant[],
  point: Point,
  mentionType: string
): { message: string; prefix: string; suffix: string } => {
  const blockIndex = point.path[0] ?? 0;
  const childIndex = point.path[1] ?? 0;
  const prefixLines: string[] = [];
  const suffixLines: string[] = [];

  for (let b = 0; b < children.length; b += 1) {
    const block = children[b];

    if (!isElementNode(block)) {
      if (b < blockIndex) prefixLines.push('');
      else if (b > blockIndex) suffixLines.push('');
      continue;
    }

    if (b < blockIndex) {
      prefixLines.push(
        block.children
          .map((node) => serializePromptNodeCompact(node, mentionType))
          .join('')
      );
      continue;
    }

    if (b > blockIndex) {
      suffixLines.push(
        block.children
          .map((node) => serializePromptNodeCompact(node, mentionType))
          .join('')
      );
      continue;
    }

    let prefixLine = '';
    let suffixLine = '';

    for (let c = 0; c < block.children.length; c += 1) {
      const child = block.children[c];

      if (!child) continue;
      if (c < childIndex) {
        prefixLine += serializePromptNodeCompact(child, mentionType);
      } else if (c > childIndex) {
        suffixLine += serializePromptNodeCompact(child, mentionType);
      } else if (isMention(child, mentionType) || isCiteNode(child)) {
        prefixLine += serializePromptNodeCompact(child, mentionType);
      } else {
        const text = nodeText(child);

        prefixLine += text.slice(0, point.offset);
        suffixLine += text.slice(point.offset);
      }
    }

    prefixLines.push(prefixLine);
    suffixLines.push(suffixLine);
  }

  const prefix = prefixLines.join('\n');
  const suffix = suffixLines.join('\n');

  return { message: prefix + suffix, prefix, suffix };
};

const isComboboxOpen = (editor: Editor) =>
  getEditorRootElement(editor)?.getAttribute('role') === 'combobox';

const toValue = (message: string, mentionType: string) =>
  message.split('\n').map((line) => {
    const children: Descendant[] = [];

    for (const part of parsePromptMessage(line)) {
      if (part.type === 'text') {
        children.push({ text: part.text });
      } else if (part.type === 'mention') {
        const prev = children.at(-1);

        if (!prev || isElementNode(prev)) {
          children.push({ text: '' });
        }

        children.push({
          children: [{ text: '' }],
          ...(part.label.trim().length > 0 ? { label: part.label } : {}),
          ref: part.ref,
          type: mentionType,
        });
      } else {
        const prev = children.at(-1);

        if (!prev || isElementNode(prev)) {
          children.push({ text: '' });
        }

        children.push({
          children: [{ text: '' }],
          cite: part.cite,
          citeKey: nextCiteKey(),
          type: PROMPT_CITE_TYPE,
        });
      }
    }

    const last = children.at(-1);

    if (!last || isElementNode(last)) {
      children.push({ text: '' });
    }

    return { children, type: 'paragraph' };
  });

const countDocMentions = (
  nodes: readonly Descendant[],
  mentionType: string
): number => {
  let count = 0;

  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (isMention(node, mentionType)) {
      count += 1;
    } else {
      count += countDocMentions(node.children, mentionType);
    }
  }

  return count;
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
 * Presses the form's first submit button if enabled. With `report`, the parent
 * renders the just-typed text before the click.
 */
const submitPromptForm = (editor: BaseEditor, report?: () => void): boolean => {
  const form = getEditorRootElement(editor)?.closest('form');

  if (!form) return false;
  if (report) flushSync(report);

  const view = form.ownerDocument.defaultView;
  const ButtonCtor = view?.HTMLButtonElement ?? globalThis.HTMLButtonElement;
  const InputCtor = view?.HTMLInputElement ?? globalThis.HTMLInputElement;

  const send = Array.from(form.elements).find(
    (control): control is HTMLButtonElement | HTMLInputElement =>
      ((typeof ButtonCtor === 'function' && control instanceof ButtonCtor) ||
        (typeof InputCtor === 'function' && control instanceof InputCtor)) &&
      control.type === 'submit'
  );

  if (!send || send.disabled) return false;

  send.click();

  return true;
};

type OpenCiteCommentState = {
  citeKey: string;
  removeOnCancel?: {
    addedLeadingSpace: boolean;
    addedTrailingSpace: boolean;
  };
  sourceAnchor?: PromptCiteSourceAnchor;
};

type PromptEditorCallbacks = {
  citeContainerRef?: React.RefObject<HTMLElement | null>;
  commands: readonly PromptCommand[];
  findChipItem: (ref: string) => PromptEditorItem | undefined;
  isKnownChip: (ref: string, label: string) => boolean;
  items: readonly PromptEditorItem[];
  loadChipPreview?: (
    element: MentionPreviewElement,
    signal: AbortSignal
  ) => Promise<React.ReactNode>;
  menuPlacement: 'bottom' | 'top';
  openCiteComment: OpenCiteCommentState | null;
  pinnedSkills: readonly string[];
  recordResolvedItems: (items: readonly PromptEditorItem[]) => void;
  refSources: readonly PromptContextSource[];
  searchTimeoutMs: number;
  setOpenCiteComment: React.Dispatch<
    React.SetStateAction<OpenCiteCommentState | null>
  >;
  skills: readonly PromptSkill[];
  sources: readonly PromptContextSource[];
  onJumpToCite?: (cite: PromptCite) => void;
  onPinSkill?: (skill: PromptSkill) => void;
  onSubmitCiteAndSend: () => void;
};

const PromptEditorRuntimeContext =
  React.createContext<PromptEditorCallbacks | null>(null);

const PromptEditorUiPlugin = definePlugin({
  key: 'promptEditorUi',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'promptEditorUi',
        initialState: (): {
          completionProvider: PromptCompletionProvider | null;
          hasCommands: boolean;
          hasCompletion: boolean;
          hasItems: boolean;
          hasRefSources: boolean;
          hasSkills: boolean;
          markdownReveal: boolean;
          slots: readonly PromptSlotSpec[];
        } => ({
          completionProvider: null,
          hasCommands: false,
          hasCompletion: false,
          hasItems: false,
          hasRefSources: false,
          hasSkills: false,
          markdownReveal: false,
          slots: EMPTY_SLOTS,
        }),
      }),
      provide(dataTransferFormatFacet, {
        decode: ({ data, editor }) => {
          const parsed = htmlParseSlice(editor, data, {
            lossPolicy: 'allow',
          });

          return parsed.ok ? parsed.slice : null;
        },
        mimeType: 'text/html',
        scope: 'document',
      }),
      provide(decorationFacet, {
        pluginKey: 'promptEditorUi',
        decorate: {
          observe: ({
            refresh,
            store,
          }: {
            readonly refresh: (opts?: {
              readonly nodeKeys?: readonly string[] | 'all';
            }) => void;
            readonly store: StateStore<Record<string, unknown>>;
          }) =>
            store.subscribe(() => {
              refresh({ nodeKeys: 'all' });
            }),
          read: ({
            editor,
            entry: [node, path],
          }: {
            readonly editor: BaseEditor;
            readonly entry: readonly [Descendant, Path];
          }) => {
            if (!isTextNode(node) || node.text.length === 0) return [];

            const { markdownReveal, slots } = getPluginStore<{
              markdownReveal: boolean;
              slots: readonly PromptSlotSpec[];
            }>(editor, 'promptEditorUi').get();

            if (!markdownReveal && slots.length === 0) return [];

            const children = childrenGet(editor);
            const blockIndex = path[0] ?? 0;
            const inCodeFence =
              getBlockFenceStates(children)[blockIndex] ?? false;
            const isLineStart = path.at(-1) === 0;
            const ranges: Array<{
              attributes: Record<string, string>;
              key: string;
              range: Range;
            }> = [];
            const pathKey = path.join(',');

            if (markdownReveal) {
              const scanned = scanPromptMarkdownSegment(node.text, {
                inCodeFence,
                isLineStart,
              });

              for (let i = 0; i < scanned.spans.length; i += 1) {
                const span = scanned.spans[i];

                if (span.openEnd > span.openStart) {
                  ranges.push({
                    attributes: {
                      'data-md-role': 'delimiter',
                      'data-md-token': span.kind,
                    },
                    key: `md-open:${pathKey}:${i}:${span.openStart}`,
                    range: {
                      anchor: { offset: span.openStart, path },
                      focus: { offset: span.openEnd, path },
                    },
                  });
                }
                if (span.contentEnd > span.contentStart) {
                  ranges.push({
                    attributes: {
                      'data-md-role': 'content',
                      'data-md-token': span.kind,
                    },
                    key: `md-content:${pathKey}:${i}:${span.contentStart}`,
                    range: {
                      anchor: { offset: span.contentStart, path },
                      focus: { offset: span.contentEnd, path },
                    },
                  });
                }
                if (span.closeEnd > span.closeStart) {
                  ranges.push({
                    attributes: {
                      'data-md-role': 'delimiter',
                      'data-md-token': span.kind,
                    },
                    key: `md-close:${pathKey}:${i}:${span.closeStart}`,
                    range: {
                      anchor: { offset: span.closeStart, path },
                      focus: { offset: span.closeEnd, path },
                    },
                  });
                }
              }
            }

            if (slots.length > 0 && !inCodeFence) {
              const foundSlots = extractPromptSlots(node.text, slots);

              for (let i = 0; i < foundSlots.length; i += 1) {
                const slot = foundSlots[i];

                ranges.push({
                  attributes: {
                    'data-slot-name': slot.name,
                    'data-slot-token': 'true',
                  },
                  key: `slot:${pathKey}:${i}:${slot.start}`,
                  range: {
                    anchor: { offset: slot.start, path },
                    focus: { offset: slot.end, path },
                  },
                });
              }
            }

            return ranges;
          },
        },
      }),
    ];
  },
});

const MENTION_PREVIOUS_CHAR_PATTERN = /^$|^[\s"']$/;
const SKILL_TRIGGERS = ['$', '¥', '￥', '＄'] as const;

const hasPromptItems = (editor: Editor) =>
  getPluginStore(editor, PromptEditorUiPlugin).get('hasItems') &&
  !isSelectionInCodeContext(editor);

const hasPromptCommands = (editor: Editor) =>
  getPluginStore(editor, PromptEditorUiPlugin).get('hasCommands') &&
  !isSelectionInCodeContext(editor);

const hasPromptSkills = (editor: Editor) =>
  getPluginStore(editor, PromptEditorUiPlugin).get('hasSkills') &&
  !isSelectionInCodeContext(editor);

const hasPromptRefSources = (editor: Editor) =>
  getPluginStore(editor, PromptEditorUiPlugin).get('hasRefSources') &&
  !isSelectionInCodeContext(editor);

const ACTIVE_AT_QUERY_RE = /(?:^|[\s"'])@[^\s]*$/;
const ACTIVE_SLASH_QUERY_RE = /(?:^|[\s"'])\/[^\s]*$/;
const ACTIVE_SKILL_QUERY_RE = /(?:^|[\s"'])[$¥￥＄]([^\s]*)$/;
const ACTIVE_REF_QUERY_RE = /(?:^|[\s"'])#[a-zA-Z0-9._:/-]*$/;

const hasActiveComboboxQuery = (editor: BaseEditor) => {
  const selection = selectionGet(editor);

  if (!selection || !rangeIsCollapsed(selection)) return false;

  const entry = nodesGet(editor, selection.anchor.path);

  if (!entry || !isTextNode(entry[0])) return false;

  const beforeCaret = entry[0].text.slice(0, selection.anchor.offset);
  const state = getPluginStore(editor, PromptEditorUiPlugin).get();

  if (state.hasItems && ACTIVE_AT_QUERY_RE.test(beforeCaret)) return true;
  if (state.hasCommands && ACTIVE_SLASH_QUERY_RE.test(beforeCaret)) return true;
  if (state.hasRefSources && ACTIVE_REF_QUERY_RE.test(beforeCaret)) return true;

  if (state.hasSkills) {
    const match = ACTIVE_SKILL_QUERY_RE.exec(beforeCaret);

    if (match && !isCurrencySkillQuery(match[1] ?? '')) return true;
  }

  return false;
};

const canTriggerPromptCompletion = (editor: Editor) => {
  const uiState = getPluginStore(editor, PromptEditorUiPlugin).get();
  if (
    !uiState.hasCompletion ||
    getPluginStore(editor, PromptEditorPlugin).get('isReceiving')
  ) {
    return false;
  }
  if (editor.state.readOnly) return false;
  if (promptEditorIsTriggerActive(editor) || isSelectionInCodeContext(editor)) {
    return false;
  }

  const selection = selectionGet(editor);

  if (
    !selection ||
    !selectionIsCollapsed(editor) ||
    !selectionIsAtBlockEnd(editor)
  ) {
    return false;
  }

  const block = nodesBlock(editor, { at: selection });

  return Boolean(block && !nodesIsEmpty(editor, block[0]));
};

function PromptGhostText() {
  const suggestionNodes = usePluginStore(CopilotPlugin, 'suggestionNodes');

  if (suggestionNodes.length === 0) return null;

  const text = (suggestionNodes as readonly Descendant[])
    .map((node) => nodeText(node))
    .join('');

  if (!text) return null;

  return (
    <span
      className="pointer-events-none text-muted-foreground/70 select-none"
      contentEditable={false}
      data-copilot-ghost=""
      data-slot="prompt-ghost-text"
    >
      {text}
    </span>
  );
}

const PromptCitePlugin = definePlugin({
  key: PROMPT_CITE_TYPE,
  build: () => [
    schemaContribution(
      {
        element: {
          properties: {
            cite: property.json({
              required: true,
              validate: isPromptCite,
              validationVersion: 1,
            }),
            citeKey: property.string({
              required: true,
              validate: (value): value is string =>
                typeof value === 'string' && value.length > 0,
              validationVersion: 1,
            }),
          },
          void: 'markable-inline',
        },
      },
      PROMPT_CITE_TYPE
    ),
  ],
});

function PromptCiteElement(props: EditorElementProps<typeof PromptCitePlugin>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const [chipElement, setChipElement] = React.useState<HTMLSpanElement | null>(
    null
  );
  const { cite } = props.element;
  const citeKey = props.element.citeKey ?? '';
  const openTarget =
    runtime && citeKey && runtime.openCiteComment?.citeKey === citeKey
      ? runtime.openCiteComment
      : null;

  const focusAfterChip = () => {
    if (editor.state.readOnly) return;

    const path = nodesPath(editor, props.element);

    if (path) {
      editor.update({ history: 'skip' }, (tx) => {
        const after = pointsAfter(tx, path);

        if (!after) return;

        const nextNode = nodesGet(tx, after.path)?.[0];
        const nextText = isTextNode(nextNode) ? nextNode.text : '';
        const targetPoint =
          nextText.startsWith(' ') && after.offset === 0
            ? { offset: 1, path: after.path }
            : after;

        selectionSet(tx, { anchor: targetPoint, focus: targetPoint });
      });
    }
    focusEditor(editor);
  };

  const removeChip = (removeSurrounding?: {
    addedLeadingSpace: boolean;
    addedTrailingSpace: boolean;
  }) => {
    if (editor.state.readOnly) return;

    const path = nodesPath(editor, props.element);

    if (!path) return;

    editor.update((tx) => {
      if (removeSurrounding?.addedTrailingSpace) {
        const afterPath = pathNext(path);
        const afterNode = nodesGet(tx, afterPath)?.[0];

        if (isTextNode(afterNode) && afterNode.text.startsWith(' ')) {
          textDelete(tx, {
            at: {
              anchor: { offset: 0, path: afterPath },
              focus: { offset: 1, path: afterPath },
            },
          });
        }
      }
      nodesRemove(tx, { at: path });
      if (removeSurrounding?.addedLeadingSpace && (path.at(-1) ?? 0) > 0) {
        const beforePath = pathPrevious(path);
        const beforeNode = nodesGet(tx, beforePath)?.[0];

        if (isTextNode(beforeNode) && beforeNode.text.endsWith(' ')) {
          const len = beforeNode.text.length;

          textDelete(tx, {
            at: {
              anchor: { offset: len - 1, path: beforePath },
              focus: { offset: len, path: beforePath },
            },
          });
        }
      }
    });
    focusEditor(editor);
  };

  const saveComment = (comment: string) => {
    if (editor.state.readOnly) return;

    const nextCite = withPromptCiteComment(cite, comment);

    if (nextCite.comment === cite.comment) return;

    const path = nodesPath(editor, props.element);

    if (!path) return;

    editor.update((tx) => {
      nodesSet(tx, { cite: nextCite }, { at: path });
    });
  };

  const label = promptCiteLabel(cite, 40);
  const resolvedSourceAnchor =
    openTarget?.sourceAnchor ??
    (openTarget
      ? (findPromptCiteSourceAnchor(
          runtime?.citeContainerRef?.current ?? null,
          cite
        ) ?? undefined)
      : undefined);

  return (
    <EditorElement
      {...props}
      as="span"
      className="group/selected mx-0.5 inline-block max-w-[min(18rem,calc(100%-0.25rem))] align-baseline"
    >
      <span
        ref={setChipElement}
        className={cn(
          'inline-flex max-w-full items-baseline gap-1 rounded-md border border-border/80 bg-muted/60 py-0.5 ps-1.5 pe-0.5 align-baseline text-[13px] leading-[18px] font-medium text-foreground shadow-2xs select-none group-data-[editor-selected=true]/selected:ring-2 group-data-[editor-selected=true]/selected:ring-ring',
          cite.comment && 'border-primary/35 bg-primary/10'
        )}
        contentEditable={false}
        data-cite-has-comment={cite.comment ? 'true' : undefined}
        data-cite-source-kind={cite.source}
        data-slot="prompt-cite-chip"
      >
        <button
          aria-label={`Jump to cited text: ${label}`}
          className="inline-flex min-w-0 items-baseline gap-1 rounded-xs text-start text-inherit outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
          data-slot="prompt-cite-jump"
          title={cite.text}
          type="button"
          onClick={() => runtime?.onJumpToCite?.(cite)}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <QuoteIcon
            aria-hidden
            className="size-3 shrink-0 self-center text-muted-foreground"
          />
          <span className="min-w-0 truncate overflow-clip">{label}</span>
        </button>
        {readOnly ? null : (
          <>
            <button
              aria-label={
                cite.comment
                  ? 'Edit citation comment'
                  : 'Add comment to citation'
              }
              className="inline-flex size-4 shrink-0 items-center justify-center self-center rounded-xs text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
              data-slot="prompt-cite-comment-trigger"
              title={cite.comment ? 'Edit comment' : 'Add comment'}
              type="button"
              onClick={() => {
                runtime?.setOpenCiteComment((current) =>
                  current?.citeKey === citeKey ? null : { citeKey }
                );
              }}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              <PencilIcon className="size-2.5" />
            </button>
            <button
              aria-label="Remove citation"
              className="inline-flex size-4 shrink-0 items-center justify-center self-center rounded-xs text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
              data-slot="prompt-cite-remove"
              title="Remove citation"
              type="button"
              onClick={() => {
                if (openTarget) runtime?.setOpenCiteComment(null);
                removeChip();
              }}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              <XIcon className="size-3" />
            </button>
          </>
        )}
      </span>
      {openTarget ? (
        <PromptCiteCommentPopover
          key={`${citeKey}:${cite.comment ?? ''}`}
          chipElement={chipElement}
          cite={cite}
          open
          sourceAnchor={resolvedSourceAnchor}
          onCancel={() => {
            const removeSpec = openTarget.removeOnCancel;

            runtime?.setOpenCiteComment(null);
            if (removeSpec) {
              removeChip(removeSpec);
            } else {
              focusAfterChip();
            }
          }}
          onClose={() => {
            runtime?.setOpenCiteComment(null);
            focusAfterChip();
          }}
          onSave={saveComment}
          onSaveAndSend={(comment) => {
            saveComment(comment);
            runtime?.setOpenCiteComment(null);
            runtime?.onSubmitCiteAndSend();
          }}
        />
      ) : null}
      {props.children}
    </EditorElement>
  );
}

const resolvePromptChipIcon = (
  runtime: PromptEditorCallbacks | null,
  ref: string,
  group: string | undefined
) => {
  if (!runtime) return undefined;
  if (classifyPromptChipKind(ref) === 'skill') {
    return runtime.skills.find((skill) => `skill:${skill.name}` === ref)?.icon;
  }

  return [...runtime.sources, ...runtime.refSources].find(
    (source) =>
      source.label === group || source.items?.some((entry) => entry.ref === ref)
  )?.icon;
};

function PromptMentionElement(props: EditorElementProps<typeof MentionPlugin>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const item = runtime?.findChipItem(props.element.ref);
  const chipKind = classifyPromptChipKind(props.element.ref);
  const chipPrefix =
    chipKind === 'skill' ? '$' : chipKind === 'ref' ? '#' : '@';
  const icon = resolvePromptChipIcon(runtime, props.element.ref, item?.group);
  const hasPreview = Boolean(
    item?.preview ||
    item?.description ||
    item?.group ||
    runtime?.loadChipPreview
  );

  const removeChip = (close: () => void) => {
    close();
    if (editor.state.readOnly) return;

    const path = nodesPath(editor, props.element);

    if (path) {
      editor.update((tx) => {
        nodesRemove(tx, { at: path });
      });
    }
    focusEditor(editor);
  };

  return (
    <MentionElement
      {...props}
      className="border border-border/80 bg-muted/60 align-baseline text-[13px] leading-[18px] font-medium text-foreground shadow-2xs"
      icon={icon}
      loadPreview={runtime?.loadChipPreview}
      prefix={chipPrefix}
      previewTrigger="hover"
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
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const menuPlacement = runtime?.menuPlacement ?? 'bottom';
  const [drillState, setDrillState] = React.useState<{
    anchorKey: string;
    sourceId: string;
  } | null>(null);
  const activeSourceRef = React.useRef<string | null>(null);
  const queryRef = React.useRef('');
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
        const mentionType = pluginElementType(editor, MentionPlugin);
        const context: PromptCommandRunContext = {
          args,
          insertMention: (item) => {
            mentionInsert(tx, item, { trailingSpace: true });
          },
          insertText: (text) => {
            textInsert(tx, text);
          },
          message: toMessage(tx.children(), mentionType),
          setMessage: (next) => {
            valueReplace(tx, { children: toValue(next, mentionType) });
            const end = pointsEnd(tx, []);

            if (end) selectionSet(tx, end);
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
      if (!range || editor.state.readOnly) return;

      editor.update({ history: 'new-batch' }, (tx) => {
        textDelete(tx, { at: range });
        selectionSet(tx, rangeStart(range));
        createCommandSelect(command, args)(tx);
      });
      focusEditor(editor);
    },
    [createCommandSelect, editor]
  );

  const openParameterizedCommand = React.useCallback(
    (command: PromptCommand, matchRange: Range, inlineArg: string) => {
      const caretRect =
        resolveRangeRect(editor, matchRange) ??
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
    focusEditor(editor);
  }, [editor]);

  return (
    <>
      <InlineCombobox
        editableRef={editableRef}
        trigger="@"
        triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
        triggerQuery={hasPromptItems}
        onKeyDown={(event) =>
          handleMentionSubmenuKeyDown({
            activeSourceId: activeSourceRef.current,
            editable: editableRef.current,
            event,
            onExitSubmenu: () => setDrillState(null),
            query: queryRef.current,
          })
        }
      >
        <PromptEditorOptions
          activeSourceRef={activeSourceRef}
          drillState={drillState}
          queryRef={queryRef}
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

      <InlineCombobox
        editableRef={editableRef}
        trigger={SKILL_TRIGGERS}
        triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
        triggerQuery={hasPromptSkills}
      >
        <PromptSkillOptions editableRef={editableRef} />
      </InlineCombobox>

      <InlineCombobox
        editableRef={editableRef}
        queryPattern={REF_QUERY_PATTERN}
        trigger="#"
        triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
        triggerQuery={hasPromptRefSources}
      >
        <PromptRefOptions />
      </InlineCombobox>

      {pendingCommand?.command.arguments ? (
        <CommandArgumentPopover
          anchorRect={pendingCommand.anchorRect}
          arguments={pendingCommand.command.arguments}
          description={pendingCommand.command.description}
          inlineArg={pendingCommand.inlineArg}
          open={true}
          side={menuPlacement}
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
  queryRef,
  setDrillState,
}: {
  activeSourceRef: React.RefObject<string | null>;
  drillState: { anchorKey: string; sourceId: string } | null;
  queryRef: React.RefObject<string>;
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
  const hasMatch = Boolean(match);
  const anchorKey = match
    ? `${match.range.anchor.path.join(',')}:${match.range.anchor.offset}`
    : '';
  const activeSourceId =
    drillState && drillState.anchorKey === anchorKey
      ? drillState.sourceId
      : null;

  React.useLayoutEffect(() => {
    activeSourceRef.current = activeSourceId;
    queryRef.current = query;
  }, [activeSourceId, activeSourceRef, query, queryRef]);

  React.useEffect(() => {
    if (!hasMatch) {
      setDrillState(null);
    }
  }, [hasMatch, setDrillState]);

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

    const triggerStart = rangeStart(match.range);
    const queryStart = {
      offset: triggerStart.offset + match.trigger.length,
      path: triggerStart.path,
    };
    const queryEnd = rangeEnd(match.range);

    editor.update({ history: 'skip' }, (tx) => {
      textDelete(tx, { at: { anchor: queryStart, focus: queryEnd } });
      selectionSet(tx, queryStart);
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

  const comboboxPlacement =
    runtime?.menuPlacement === 'top' ? 'top-start' : 'bottom-start';

  return (
    <InlineComboboxContent
      aria-busy={isSearching || undefined}
      className="my-1.5"
      placement={comboboxPlacement}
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
            <ChevronLeftIcon className="size-3.5 rtl:rotate-180" />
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
              <ChevronRightIcon className="ms-auto size-3.5 text-muted-foreground rtl:rotate-180" />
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
                mentionInsert(
                  tx,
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
                <span className="max-w-full truncate text-xs text-muted-foreground max-sm:hidden">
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

  const comboboxPlacement =
    runtime?.menuPlacement === 'top' ? 'top-start' : 'bottom-start';

  return (
    <InlineComboboxContent className="my-1.5" placement={comboboxPlacement}>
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
                      const resolvedInlineArg =
                        inlineArg ||
                        (matchParameterizedCommand(query, [command])
                          ?.inlineArg ??
                          '');

                      dismiss();
                      onOpenParameterized(command, range, resolvedInlineArg);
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

function PromptSkillOptions({
  editableRef,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
}) {
  const editor = useEditor();
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const skills = runtime?.skills ?? EMPTY_SKILLS;
  const pinnedSkills = runtime?.pinnedSkills ?? EMPTY_PINNED_SKILLS;
  const onPinSkill = runtime?.onPinSkill;
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const dismiss = useInlineComboboxDismiss();
  const isCurrency = isCurrencySkillQuery(query);

  React.useLayoutEffect(() => {
    if (match && isCurrency) {
      dismiss();
    }
  }, [dismiss, isCurrency, match]);

  const matchedSkills = React.useMemo(() => {
    if (isCurrency) return EMPTY_SKILLS;

    return rankOptions(
      skills.map((skill) => ({
        ...skill,
        keywords: [
          skill.name,
          ...(skill.description ? [skill.description] : []),
          ...(skill.group ? [skill.group] : []),
          ...(skill.keywords ?? []),
        ],
      })),
      query
    ).slice(0, 30);
  }, [isCurrency, query, skills]);

  const pinSkillAtMatch = React.useCallback(
    (skill: PromptSkill) => {
      if (!match || !onPinSkill) return;

      const { range } = match;

      editor.update({ history: 'new-batch' }, (tx) => {
        textDelete(tx, { at: range });
        selectionSet(tx, rangeStart(range));
      });
      dismiss();
      onPinSkill(skill);
      focusEditor(editor);
    },
    [dismiss, editor, match, onPinSkill]
  );

  const onPinAtMatch = React.useEffectEvent(pinSkillAtMatch);

  // Capture-phase Alt+Enter intercepts skill pinning before ComboboxOwner
  // ignores modified keys or PromptEditorPlugin.shortcuts.send runs.
  React.useEffect(() => {
    const editable = editableRef.current;

    if (
      !editable ||
      !match ||
      isCurrency ||
      !onPinSkill ||
      matchedSkills.length === 0
    ) {
      return undefined;
    }

    const onCaptureKeyDown = (event: KeyboardEvent) => {
      if (
        isComposingKeyEvent(event) ||
        event.key !== 'Enter' ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }

      const listboxId = editable.getAttribute('aria-controls');
      const listbox = listboxId
        ? editable.ownerDocument.getElementById(listboxId)
        : null;
      const activeOption = listbox?.querySelector<HTMLElement>(
        '[role="option"][aria-selected="true"], [role="option"][data-active="true"]'
      );
      const activeSkillName = activeOption?.dataset.skillName;
      const targetSkill =
        (activeSkillName
          ? matchedSkills.find((s) => s.name === activeSkillName)
          : undefined) ?? matchedSkills[0];

      if (!targetSkill) return;

      event.preventDefault();
      event.stopPropagation();
      onPinAtMatch(targetSkill);
    };

    editable.addEventListener('keydown', onCaptureKeyDown, true);

    return () => {
      editable.removeEventListener('keydown', onCaptureKeyDown, true);
    };
  }, [editableRef, isCurrency, match, matchedSkills, onPinSkill]);

  if (isCurrency) return null;

  const comboboxPlacement =
    runtime?.menuPlacement === 'top' ? 'top-start' : 'bottom-start';

  return (
    <InlineComboboxContent className="my-1.5" placement={comboboxPlacement}>
      <InlineComboboxEmpty>No skills</InlineComboboxEmpty>
      <InlineComboboxGroup>
        <InlineComboboxGroupLabel>Skills &amp; Modes</InlineComboboxGroupLabel>
        {matchedSkills.map((skill) => {
          const isPinned = pinnedSkills.includes(skill.name);

          return (
            <InlineComboboxItem
              key={skill.name}
              className="h-auto items-center gap-2 py-1.5"
              data-skill-name={skill.name}
              onSelect={(tx) => {
                mentionInsert(
                  tx,
                  {
                    label: skill.label,
                    ref: `skill:${skill.name}`,
                  },
                  { trailingSpace: true }
                );
                if (skill.template) {
                  textInsert(tx, skill.template);
                }
              }}
            >
              {skill.icon ? (
                <span className="shrink-0 text-muted-foreground">
                  {skill.icon}
                </span>
              ) : null}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium">${skill.label}</span>
                  {isPinned ? (
                    <span className="rounded bg-primary/15 px-1 py-0.5 text-xs font-medium text-foreground">
                      Pinned
                    </span>
                  ) : null}
                </div>
                {skill.description ? (
                  <div className="line-clamp-2 text-xs leading-snug whitespace-normal text-muted-foreground">
                    {skill.description}
                  </div>
                ) : null}
              </div>
              {onPinSkill ? (
                <button
                  aria-label={`Pin ${skill.label}`}
                  className="ms-auto inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                  title="Pin as Custom Mode (Alt+Enter)"
                  type="button"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    pinSkillAtMatch(skill);
                  }}
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                >
                  <PinIcon className="size-3.5" />
                </button>
              ) : null}
            </InlineComboboxItem>
          );
        })}
      </InlineComboboxGroup>
    </InlineComboboxContent>
  );
}

function PromptRefOptions() {
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const refSources = runtime?.refSources ?? EMPTY_SOURCES;
  const searchTimeoutMs = runtime?.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  const query = useInlineComboboxQuery();
  const [asyncState, setAsyncState] = React.useState<{
    items: readonly PromptEditorItem[];
    scope: string;
  }>({ items: EMPTY_ITEMS, scope: '' });
  const searchSeqRef = React.useRef(0);
  const recordResolvedRef = React.useRef(runtime?.recordResolvedItems);

  React.useLayoutEffect(() => {
    recordResolvedRef.current = runtime?.recordResolvedItems;
  });

  const searchableSources = React.useMemo(
    () =>
      refSources.filter(
        (
          source
        ): source is PromptContextSource & {
          search: NonNullable<PromptContextSource['search']>;
        } => typeof source.search === 'function'
      ),
    [refSources]
  );
  const searchableSourcesRef = React.useRef(searchableSources);

  React.useLayoutEffect(() => {
    searchableSourcesRef.current = searchableSources;
  });

  const searchableSignature = searchableSources
    .map((source) => `${source.id}:${getFunctionId(source.search)}`)
    .join('\0');
  const searchScope = `${query}\0${searchableSignature}`;
  const isSearching =
    searchableSources.length > 0 && asyncState.scope !== searchScope;
  const asyncItems =
    asyncState.scope === searchScope ? asyncState.items : EMPTY_ITEMS;

  React.useEffect(() => {
    const currentSources = searchableSourcesRef.current;

    if (currentSources.length === 0) return undefined;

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
            () => finish(EMPTY_ITEMS)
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
  }, [query, searchScope, searchTimeoutMs, searchableSignature]);

  const combinedItems = React.useMemo(() => {
    const seen = new Set<string>();
    const merged: PromptEditorItem[] = [];
    const pushItem = (item: PromptEditorItem) => {
      if (seen.has(item.ref)) return;
      seen.add(item.ref);
      merged.push(item);
    };

    for (const source of refSources) {
      for (const item of source.items ?? EMPTY_ITEMS) {
        pushItem({ ...item, group: item.group ?? source.label });
      }
    }
    if (searchableSources.length > 0) {
      for (const item of asyncItems) pushItem(item);
    }

    return merged;
  }, [asyncItems, refSources, searchableSources.length]);

  const options = React.useMemo(
    () =>
      rankOptions(
        combinedItems.map((item) => {
          const colonIdx = item.ref.indexOf(':');
          const refId = colonIdx > 0 ? item.ref.slice(colonIdx + 1) : '';

          return {
            ...item,
            keywords: [
              item.ref,
              ...(refId ? [refId] : []),
              ...(item.description && item.description !== item.ref
                ? [item.description]
                : []),
              ...(item.group ? [item.group] : []),
              ...(item.keywords ?? []),
            ],
          };
        }),
        query
      ).slice(0, 40),
    [combinedItems, query]
  );

  const comboboxPlacement =
    runtime?.menuPlacement === 'top' ? 'top-start' : 'bottom-start';

  // Never set `aria-busy` while 0 options match so pressing Enter on a literal
  // `#heading` or unmatched ref query is never swallowed during async search.
  return (
    <InlineComboboxContent
      aria-busy={isSearching && options.length > 0 ? true : undefined}
      className="my-1.5"
      placement={comboboxPlacement}
    >
      <InlineComboboxEmpty role={isSearching ? 'status' : undefined}>
        {isSearching ? 'Searching…' : 'No matching references'}
      </InlineComboboxEmpty>
      <InlineComboboxGroup>
        {options.map((item) => (
          <InlineComboboxItem
            key={item.ref}
            className="h-auto flex-col items-start gap-0 py-1"
            onSelect={(tx) => {
              mentionInsert(
                tx,
                {
                  label: item.label,
                  ref: item.ref,
                },
                { trailingSpace: true }
              );
            }}
          >
            <span className="max-w-full truncate">#{item.label}</span>
            {item.description ? (
              <span className="max-w-full truncate text-xs text-muted-foreground">
                {item.description}
              </span>
            ) : null}
          </InlineComboboxItem>
        ))}
      </InlineComboboxGroup>
    </InlineComboboxContent>
  );
}

/**
 * A message field for a chat form: a text area that also holds expandable `@`
 * context chips, `#` reference chips, `$` skills, and parameterized `/`
 * commands. Enter presses the form's Send button, and the message is the typed
 * text with each chip as `<mention ref="…">label</mention>`.
 */
export function PromptEditor({
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  autoFocus,
  citeContainerRef,
  className,
  commands,
  complete,
  completionDebounceMs = DEFAULT_COMPLETION_DEBOUNCE_MS,
  disabled,
  enterKeyHint = 'send',
  history,
  id,
  items,
  loadChipPreview,
  markdownReveal,
  menuPlacement = 'bottom',
  name,
  pinnedSkills,
  placeholder,
  rawPasteShortcut,
  ref,
  refSources,
  searchTimeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  skills,
  slots,
  slotValues,
  sources,
  value,
  onChange,
  onFiles,
  onJumpToCite,
  onKeyDown,
  onPaste,
  onPinSkill,
  onSlotChange,
  onStash,
}: {
  'aria-describedby'?: string;
  'aria-invalid'?: React.AriaAttributes['aria-invalid'];
  'aria-label'?: string;
  'aria-labelledby'?: string;
  /** Focuses the field on mount when it is not disabled. */
  autoFocus?: boolean;
  /** Container queried when re-opening a cite chip's comment popover via its edit icon. */
  citeContainerRef?: React.RefObject<HTMLElement | null>;
  className?: string;
  /** Parameterized `/` commands offered in this composer. */
  commands?: readonly PromptCommand[];
  /**
   * Inline ghost-text completion provider or `CopilotPlugin` HTTP options.
   * `Tab` accepts, `Mod+Right` accepts the next word, `Escape` dismisses,
   * and `Ctrl+Space` triggers manually.
   */
  complete?: CopilotCompleteOptions | PromptCompletionProvider;
  /** Debounce delay in ms before requesting a ghost completion. Defaults to `300`. */
  completionDebounceMs?: number;
  disabled?: boolean;
  /** Virtual keyboard action hint. Defaults to `'send'`. */
  enterKeyHint?: React.HTMLAttributes<HTMLDivElement>['enterKeyHint'];
  /** Submitted draft history navigated with ArrowUp / ArrowDown at draft boundaries. */
  history?: readonly PromptDraftSnapshot[];
  id?: string;
  /** What the `@` menu offers. Without `items` or `sources`, a typed `@` stays text. */
  items?: readonly PromptEditorItem[];
  /** Optional async loader for expandable chip preview popovers. */
  loadChipPreview?: (
    element: MentionPreviewElement,
    signal: AbortSignal
  ) => Promise<React.ReactNode>;
  /** Enables dimmed-delimiter live Markdown styling over text leaves. */
  markdownReveal?: boolean;
  /** Preferred vertical placement for `@`, `/`, `$`, `#` menus and argument popovers. Defaults to `'bottom'`. */
  menuPlacement?: 'bottom' | 'top';
  /** The key the message takes in the form's `FormData`. */
  name?: string;
  /** Currently pinned `$` skill names (Custom Modes). */
  pinnedSkills?: readonly string[];
  placeholder?: string;
  /** Enables `Cmd/Ctrl+Shift+V` raw-paste window flag without blocking native paste. */
  rawPasteShortcut?: boolean;
  ref?: React.Ref<PromptEditorHandle> | React.Ref<{ focus: () => void }>;
  /** Multi-source `#` reference pickers (PRs, issues, commits, branches). */
  refSources?: readonly PromptContextSource[];
  /** Timeout in ms for async `sources[].search` calls. Defaults to `5000`. */
  searchTimeoutMs?: number;
  /** `$` skills and pinnable Custom Modes offered in this composer. */
  skills?: readonly PromptSkill[];
  /** Declared `{{slot}}` specs highlighted and jumped with non-trapping `Tab`. */
  slots?: readonly PromptSlotSpec[];
  /** Current values for declared prompt slots. */
  slotValues?: Readonly<Record<string, string>>;
  /** Multi-source `@` context categories (e.g. Files, Diffs, Docs, People). */
  sources?: readonly PromptContextSource[];
  /** The message. A value other than the last one reported replaces the text. */
  value?: string;
  /** Called with the message after each change, and before Enter sends. */
  onChange?: (message: string) => void;
  /** Called with the files of a paste or a drop, which never enter the text. */
  onFiles?: (files: File[]) => void;
  /** Called when the user clicks an inline cite chip to jump back to its source. */
  onJumpToCite?: (cite: PromptCite) => void;
  /**
   * Runs after the `@` / `/` / `$` / `#` menus and the plain `Enter` send, which never
   * reaches it. Call `event.preventDefault()` to claim a key such as `ArrowUp`
   * or `Backspace`; guard IME events with `isComposingKeyEvent(event)` from
   * `platejs/dom`.
   *
   * `Ctrl+Enter`, `Meta+Enter`, and `Alt+Enter` reach it after the parent's
   * `value` holds the just-typed text, unless the `@` / `/` / `$` / `#` menu
   * shows a match. Call `event.preventDefault()` to claim one (for example to
   * steer a running reply); otherwise the form submits once, like a plain `Enter`.
   */
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  /**
   * Runs synchronously before `onFiles` and editor paste when the field is not
   * disabled. Call `event.preventDefault()` to claim large plain-text pastes
   * (e.g. folding them into attachment files) or custom clipboard payloads.
   */
  onPaste?: React.ClipboardEventHandler<HTMLDivElement>;
  /** Called when the user pins a `$` skill via `Alt+Enter` or the Pin button. */
  onPinSkill?: (skill: PromptSkill) => void;
  /** Called when a declared slot value is updated from the composer. */
  onSlotChange?: (name: string, value: string) => void;
  /** Called on `Cmd/Ctrl+S` to stash the current draft; return `false` to prevent clearing. */
  onStash?: (draft: PromptDraftSnapshot) => boolean | void;
}) {
  const editor = useCreateEditor(
    {
      plugins: [
        HtmlPlugin,
        toReactPlugin(MentionPlugin).configure({
          component: PromptMentionElement,
          slots: { afterEditable: PromptEditorCombobox },
        }),
        PromptCitePlugin.configure({
          component: PromptCiteElement,
        }),
        CopilotPlugin.configure({
          initialState: {
            autoTriggerQuery: ({
              editor: currentEditor,
            }: {
              readonly editor: Editor;
            }) =>
              getPluginStore(currentEditor, CopilotPlugin).get(
                'suggestionNodes'
              ).length === 0 && canTriggerPromptCompletion(currentEditor),
            debounceDelay: DEFAULT_COMPLETION_DEBOUNCE_MS,
            getPrompt: ({
              editor: currentEditor,
            }: {
              readonly editor: Editor;
            }) => {
              const selection = selectionGet(currentEditor);

              if (!selection || !rangeIsCollapsed(selection)) return '';

              const { prefix, suffix } = splitPromptMessageAtPoint(
                childrenGet(currentEditor),
                selection.anchor,
                pluginElementType(currentEditor, MentionPlugin)
              );

              if (!prefix.trim()) return '';

              return suffix
                ? `<prefix>${prefix}</prefix><suffix>${suffix}</suffix>`
                : `<prefix>${prefix}</prefix>`;
            },
            renderGhostText: PromptGhostText,
            triggerQuery: ({
              editor: currentEditor,
            }: {
              readonly editor: Editor;
            }) => canTriggerPromptCompletion(currentEditor),
          },
          shortcuts: {
            accept: null,
            promptAccept: {
              handler: ({ editor: currentEditor }) => {
                if (isComboboxOpen(currentEditor)) return false;

                return copilotAccept(currentEditor);
              },
              keys: 'tab',
              priority: 20,
            },
            promptAcceptNextWord: {
              handler: ({ editor: currentEditor }) => {
                if (isComboboxOpen(currentEditor)) return false;

                return copilotAcceptNextWord(currentEditor);
              },
              keys: 'mod+right',
            },
            promptReject: {
              handler: ({ editor: currentEditor }) => {
                if (isComboboxOpen(currentEditor)) return false;

                return copilotReject(currentEditor);
              },
              keys: 'escape',
            },
            promptTriggerSuggestion: {
              handler: ({ editor: currentEditor }) => {
                if (!canTriggerPromptCompletion(currentEditor)) return false;

                void copilotTriggerSuggestion(currentEditor);

                return true;
              },
              keys: 'ctrl+space',
            },
            reject: null,
          },
        }),
        PromptEditorPlugin.configure({
          initialState: {
            isTriggerActive: hasActiveComboboxQuery,
            parseValue: (message, currentEditor) =>
              toValue(message, pluginElementType(currentEditor, MentionPlugin)),
            serializeValue: (children, currentEditor) =>
              toMessage(
                children,
                pluginElementType(currentEditor, MentionPlugin)
              ),
          },
        }),
        PromptEditorUiPlugin.configure({
          initialState: {
            markdownReveal: Boolean(markdownReveal),
            slots: slots ?? EMPTY_SLOTS,
          },
        }),
      ],
      initialValue: ({ editor: created }) =>
        toValue(value ?? '', pluginElementType(created, MentionPlugin)),
    },
    []
  );
  const promptStore = getPluginStore(editor, PromptEditorPlugin);
  const promptUiStore = getPluginStore(editor, PromptEditorUiPlugin);
  const copilotStore = getPluginStore(editor, CopilotPlugin);
  const mentionType = pluginElementType(editor, MentionPlugin);
  const providerCompleteOptions = React.useMemo<CopilotCompleteOptions>(
    () => ({
      complete: ({ editor: currentEditor, signal }) => {
        const provider = promptUiStore.get('completionProvider');

        if (!provider) return null;

        const selection = selectionGet(currentEditor);

        if (!selection || !rangeIsCollapsed(selection)) return null;

        const { message, prefix, suffix } = splitPromptMessageAtPoint(
          childrenGet(currentEditor),
          selection.anchor,
          pluginElementType(currentEditor, MentionPlugin)
        );

        return provider({ message, prefix, signal, suffix });
      },
    }),
    [promptUiStore]
  );
  const [dragOver, setDragOver] = React.useState(false);
  const [openCiteComment, setOpenCiteComment] =
    React.useState<OpenCiteCommentState | null>(null);
  const autoFocusOnMount = React.useRef(Boolean(autoFocus && !disabled));
  // Bounded ref cache of async search hits, cleared whenever `sources` changes.
  const resolvedItemsRef = React.useRef(new Map<string, PromptEditorItem>());
  // Persistent allowlist for imperatively inserted chips so cut/paste keeps their refs.
  const insertedChipsRef = React.useRef(new Set<string>());
  const rawPasteUntilRef = React.useRef(0);
  const historyStateRef = React.useRef<PromptHistoryState | null>(null);
  const [, renderAgain] = React.useReducer((count: number) => count + 1, 0);

  React.useLayoutEffect(() => {
    historyStateRef.current = {
      entries: history ?? [],
      index: -1,
      liveDraft: null,
    };
  }, [history]);

  const sourcesSignature = [
    ...(sources ?? EMPTY_SOURCES),
    ...(refSources ?? EMPTY_SOURCES),
  ]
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
    for (const source of refSources ?? EMPTY_SOURCES) {
      for (const item of source.items ?? EMPTY_ITEMS) {
        if (!map.has(item.ref)) {
          map.set(item.ref, { ...item, group: item.group ?? source.label });
        }
      }
    }
    for (const skill of skills ?? EMPTY_SKILLS) {
      const refKey = `skill:${skill.name}`;

      if (!map.has(refKey)) {
        map.set(refKey, {
          description: skill.description,
          group: skill.group ?? 'Skills',
          label: skill.label,
          ref: refKey,
        });
      }
    }

    return map;
  }, [items, refSources, skills, sources]);

  const runtimeCallbacks = React.useMemo<PromptEditorCallbacks>(
    () => ({
      citeContainerRef,
      commands: commands ?? EMPTY_COMMANDS,
      findChipItem: (chipRef) =>
        staticCatalogMap.get(chipRef) ?? resolvedItemsRef.current.get(chipRef),
      isKnownChip: (chipRef, chipLabel) => {
        if (insertedChipsRef.current.has(`${chipRef}\0${chipLabel}`)) {
          return true;
        }

        const hit =
          staticCatalogMap.get(chipRef) ??
          resolvedItemsRef.current.get(chipRef);

        return Boolean(hit && hit.label === chipLabel);
      },
      items: items ?? EMPTY_ITEMS,
      loadChipPreview,
      menuPlacement,
      onJumpToCite,
      onPinSkill,
      onSubmitCiteAndSend: () =>
        submitPromptForm(editor, () => reportRef.current()),
      openCiteComment,
      pinnedSkills: pinnedSkills ?? EMPTY_PINNED_SKILLS,
      recordResolvedItems: (resolved) => {
        for (const item of resolved) {
          if (resolvedItemsRef.current.size > 500) {
            const oldest = resolvedItemsRef.current.keys().next().value;

            if (oldest !== undefined) resolvedItemsRef.current.delete(oldest);
          }
          resolvedItemsRef.current.set(item.ref, item);
        }
      },
      refSources: refSources ?? EMPTY_SOURCES,
      searchTimeoutMs,
      setOpenCiteComment,
      skills: skills ?? EMPTY_SKILLS,
      sources: sources ?? EMPTY_SOURCES,
    }),
    [
      citeContainerRef,
      commands,
      editor,
      items,
      loadChipPreview,
      menuPlacement,
      onJumpToCite,
      onPinSkill,
      openCiteComment,
      pinnedSkills,
      refSources,
      searchTimeoutMs,
      skills,
      sources,
      staticCatalogMap,
    ]
  );

  const report = () => {
    const message = promptEditorMessage(editor);

    onChange?.(message);
    if (value !== undefined) renderAgain();
  };
  const reportRef = React.useRef(report);
  // A modified Enter renders the parent with flushSync, then calls the
  // onKeyDown of that render, whose closure holds the just-typed text.
  const onKeyDownRef = React.useRef(onKeyDown);

  React.useImperativeHandle(
    ref,
    () => ({
      cite: (
        cite: PromptCite,
        options?: {
          openComment?: boolean;
          sourceAnchor?: PromptCiteSourceAnchor;
        }
      ) => {
        if (disabled || !isPromptCite(cite)) return false;

        const citeKey = nextCiteKey();
        let addedLeadingSpace = false;
        let addedTrailingSpace = false;

        editor.update((tx) => {
          const selection = tx.selection();
          const targetPoint = selection
            ? rangeEnd(selection)
            : pointsEnd(tx, []);

          if (targetPoint) {
            selectionSet(tx, { anchor: targetPoint, focus: targetPoint });
            const leaf = nodesGet(tx, targetPoint.path)?.[0];

            if (
              isTextNode(leaf) &&
              targetPoint.offset > 0 &&
              !/\s/.test(leaf.text[targetPoint.offset - 1] ?? '')
            ) {
              textInsert(tx, ' ');
              addedLeadingSpace = true;
            }
          }

          nodesInsert(tx, {
            children: [{ text: '' }],
            cite,
            citeKey,
            type: PROMPT_CITE_TYPE,
          });

          const caret = tx.selection();

          if (!caret || caret.kind !== 'text') return;

          const inlinePath = pathParent(caret.anchor.path);
          const inlineNode = nodesGet(tx, inlinePath)?.[0];

          if (!isElementType(inlineNode, PROMPT_CITE_TYPE)) return;

          const after = pointsAfter(tx, inlinePath);

          if (
            after &&
            pathEquals(pathParent(after.path), pathParent(inlinePath))
          ) {
            selectionSet(tx, { anchor: after, focus: after });
            const afterLeaf = nodesGet(tx, after.path)?.[0];

            if (
              !isTextNode(afterLeaf) ||
              !/^\s/.test(afterLeaf.text.slice(after.offset))
            ) {
              textInsert(tx, ' ');
              addedTrailingSpace = true;
            }
          } else {
            const point = { offset: 0, path: pathNext(inlinePath) };

            nodesInsert(tx, { text: ' ' }, { at: point.path });
            selectionSet(tx, {
              anchor: { offset: 1, path: point.path },
              focus: { offset: 1, path: point.path },
            });
            addedTrailingSpace = true;
          }
        });

        if (options?.openComment === false) {
          setOpenCiteComment(null);
          focusEditor(editor);
        } else {
          setOpenCiteComment({
            citeKey,
            removeOnCancel: { addedLeadingSpace, addedTrailingSpace },
            sourceAnchor: options?.sourceAnchor,
          });
        }

        return true;
      },
      focus: () => focusEditor(editor),
      insertMention: (
        item: { label?: string; ref: string },
        options?: { focus?: boolean; trailingSpace?: boolean }
      ) => {
        if (
          disabled ||
          editor.state.readOnly ||
          typeof item.ref !== 'string' ||
          item.ref.trim().length === 0
        ) {
          return false;
        }

        let inserted = false;
        const addTrailingSpace = options?.trailingSpace !== false;

        editor.update({ history: 'new-batch' }, (tx) => {
          const selection = tx.selection();

          if (!selection) {
            const end = pointsEnd(tx, []);

            if (!end) return;
            selectionSet(tx, { anchor: end, focus: end });
          } else if (!rangeIsCollapsed(selection)) {
            textDelete(tx, { at: selection });
          }

          const target = tx.selection()?.anchor;

          if (!target) return;

          const leaf = nodesGet(tx, target.path)?.[0];
          let needsLeadingSpace = false;

          if (isTextNode(leaf) && target.offset > 0) {
            needsLeadingSpace = !/\s/.test(leaf.text[target.offset - 1] ?? '');
          } else if (target.offset === 0 && (target.path.at(-1) ?? 0) > 0) {
            const prevSibling = nodesGet(tx, pathPrevious(target.path))?.[0];

            if (isElementNode(prevSibling)) {
              needsLeadingSpace = true;
            } else if (isTextNode(prevSibling) && prevSibling.text.length > 0) {
              needsLeadingSpace = !/\s$/.test(prevSibling.text);
            }
          }

          if (needsLeadingSpace) {
            textInsert(tx, ' ');
          }

          const mentionCountBefore = countDocMentions(
            tx.children(),
            mentionType
          );

          mentionInsert(tx, item, { trailingSpace: false });

          if (
            countDocMentions(tx.children(), mentionType) <= mentionCountBefore
          ) {
            return;
          }

          inserted = true;

          if (!addTrailingSpace) return;

          const afterCaret = tx.selection()?.anchor;

          if (!afterCaret) return;

          const afterLeaf = nodesGet(tx, afterCaret.path)?.[0];
          const remainingText = isTextNode(afterLeaf)
            ? afterLeaf.text.slice(afterCaret.offset)
            : '';

          if (!/^\s/.test(remainingText)) {
            textInsert(tx, ' ');
          }
        });

        if (!inserted) return false;

        const effectiveLabel = item.label?.trim() ? item.label : item.ref;

        insertedChipsRef.current.add(`${item.ref}\0${effectiveLabel}`);

        if (options?.focus !== false) {
          focusEditor(editor);
        }

        return true;
      },
      insertText: (
        text: string,
        options?: { focus?: boolean; typed?: boolean }
      ) => {
        if (disabled || editor.state.readOnly || text.length === 0) {
          return false;
        }

        let inserted = false;
        const root = options?.typed ? getEditorRootElement(editor) : null;

        if (options?.typed && !root) return false;

        editor.update({ history: 'new-batch' }, (tx) => {
          const selection = tx.selection();

          if (!selection) {
            const end = pointsEnd(tx, []);

            if (!end) return;
            selectionSet(tx, { anchor: end, focus: end });
          } else if (!rangeIsCollapsed(selection)) {
            textDelete(tx, { at: selection });
          }

          const target = tx.selection()?.anchor;

          if (!target) return;

          const leaf = nodesGet(tx, target.path)?.[0];
          let needsLeadingSpace = false;

          if (isTextNode(leaf) && target.offset > 0) {
            needsLeadingSpace = !/\s/.test(leaf.text[target.offset - 1] ?? '');
          } else if (target.offset === 0 && (target.path.at(-1) ?? 0) > 0) {
            const prev = nodesGet(tx, pathPrevious(target.path))?.[0];

            needsLeadingSpace =
              isElementNode(prev) ||
              (isTextNode(prev) && /\S$/.test(prev.text));
          }

          if (root) {
            if (needsLeadingSpace) textInsert(tx, ' ');
          } else {
            textInsert(tx, needsLeadingSpace ? ` ${text}` : text);
          }
          inserted = true;
        });

        if (root && inserted) {
          focusEditor(editor);
          const view = root.ownerDocument.defaultView;
          const dispatchTyped = () => {
            if (!root.isConnected || editor.state.readOnly) return;
            focusEditor(editor);
            root.dispatchEvent(
              new InputEvent('beforeinput', {
                bubbles: true,
                cancelable: true,
                data: text,
                inputType: 'insertText',
              })
            );
          };

          if (view?.requestAnimationFrame) {
            view.requestAnimationFrame(dispatchTyped);
          } else {
            dispatchTyped();
          }
        } else if (inserted && options?.focus !== false) {
          focusEditor(editor);
        }

        return inserted;
      },
    }),
    [disabled, editor, mentionType]
  );

  React.useLayoutEffect(() => {
    reportRef.current = report;
    onKeyDownRef.current = onKeyDown;
  });

  React.useLayoutEffect(() => {
    promptStore.set({
      isKnownChip: runtimeCallbacks.isKnownChip,
      onSubmit: ({ editor: currentEditor }: { readonly editor: Editor }) =>
        submitPromptForm(currentEditor, () => reportRef.current()),
    });
  }, [promptStore, runtimeCallbacks.isKnownChip]);

  React.useLayoutEffect(() => {
    promptUiStore.set({
      completionProvider: typeof complete === 'function' ? complete : null,
      hasCommands: Boolean(commands?.length),
      hasCompletion: Boolean(complete),
      hasItems: Boolean(items?.length || sources?.length),
      hasRefSources: Boolean(refSources?.length),
      hasSkills: Boolean(skills?.length),
      markdownReveal: Boolean(markdownReveal),
      slots: slots ?? EMPTY_SLOTS,
    });
  }, [
    commands,
    complete,
    items,
    markdownReveal,
    promptUiStore,
    refSources,
    skills,
    slots,
    sources,
  ]);

  React.useLayoutEffect(() => {
    copilotStore.set({
      completeOptions:
        typeof complete === 'function'
          ? providerCompleteOptions
          : (complete ?? null),
      debounceDelay: completionDebounceMs,
    });

    if (!complete) {
      copilotStop(editor);
      copilotReject(editor);
    }
  }, [
    complete,
    completionDebounceMs,
    copilotStore,
    editor,
    providerCompleteOptions,
  ]);

  React.useLayoutEffect(() => {
    if (value === undefined) return;
    promptEditorSyncValue(editor, value);
  });

  React.useEffect(() => {
    if (autoFocusOnMount.current) focusEditor(editor);
  }, [editor]);

  const editableRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const form = editableRef.current?.closest('form');

    if (!form) return undefined;

    const view = form.ownerDocument.defaultView;
    const onFormData = (event: FormDataEvent) => {
      if (name) {
        event.formData.set(name, toMessage(childrenGet(editor), mentionType));
      }
    };
    const onReset = (event: Event) => {
      if (event.target !== form || event.defaultPrevented) return;

      editor.update({ history: 'skip' }, (tx) =>
        promptEditorSetMessage(tx, '')
      );
    };
    const onSubmit = () => {
      settleInput(editor);
      flushSync(() => reportRef.current());
    };

    form.addEventListener('formdata', onFormData);
    form.addEventListener('submit', onSubmit, true);
    view?.addEventListener('reset', onReset);

    return () => {
      form.removeEventListener('formdata', onFormData);
      form.removeEventListener('submit', onSubmit, true);
      view?.removeEventListener('reset', onReset);
    };
  }, [editor, mentionType, name]);

  const showDragOver = dragOver && Boolean(onFiles) && !disabled;

  return (
    <PromptEditorRuntimeContext value={runtimeCallbacks}>
      <EditorRoot
        editor={editor}
        onValueChange={({ commit }) => {
          if (!commit.tags.includes(PROMPT_EDITOR_RECEIVE_TAG)) report();
        }}
      >
        <EditorContent
          stages={[overlays()]}
          ref={editableRef}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className={cn(
            'max-h-48 min-h-16 w-full min-w-0 flex-1 cursor-text overflow-y-auto px-3 py-3 text-base leading-7 outline-none md:text-sm md:leading-7',
            'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
            'data-drag-over:bg-accent/40 data-drag-over:ring-1 data-drag-over:ring-inset data-drag-over:ring-ring',
            '**:data-editor-drop-cursor:z-20 **:data-editor-drop-cursor:rounded-full **:data-editor-drop-cursor:bg-editor-primary',
            '**:data-editor-placeholder:text-muted-foreground **:data-editor-placeholder:opacity-100!',
            markdownReveal &&
              '[&_[data-md-role=delimiter]]:font-normal [&_[data-md-role=delimiter]]:text-muted-foreground/60 [&_[data-md-role=content][data-md-token=bold]]:font-semibold [&_[data-md-role=content][data-md-token=italic]]:italic [&_[data-md-role=content][data-md-token=strike]]:line-through [&_[data-md-role=content][data-md-token=strike]]:text-muted-foreground [&_[data-md-role=content][data-md-token=code]]:rounded [&_[data-md-role=content][data-md-token=code]]:bg-muted/80 [&_[data-md-role=content][data-md-token=code]]:px-1 [&_[data-md-role=content][data-md-token=code]]:font-mono [&_[data-md-role=content][data-md-token=code]]:text-[0.9em] [&_[data-md-role=content][data-md-token=code-fence]]:font-mono [&_[data-md-role=content][data-md-token=code-fence]]:text-[0.9em] [&_[data-md-role=content][data-md-token=code-fence]]:text-muted-foreground [&_[data-md-role=content][data-md-token=heading]]:font-semibold [&_[data-md-role=content][data-md-token=blockquote]]:italic [&_[data-md-role=content][data-md-token=blockquote]]:text-muted-foreground [&_[data-md-role=content][data-md-token=link]]:underline [&_[data-md-role=content][data-md-token=link]]:decoration-muted-foreground/60 [&_[data-md-role=content][data-md-token=link]]:underline-offset-2',
            Boolean(slots?.length) &&
              '[&_[data-slot-token=true]]:rounded [&_[data-slot-token=true]]:bg-primary/15 [&_[data-slot-token=true]]:px-1 [&_[data-slot-token=true]]:font-medium [&_[data-slot-token=true]]:text-foreground',
            className
          )}
          data-drag-over={showDragOver ? 'true' : undefined}
          data-slot="input-group-control"
          disabled={disabled}
          enterKeyHint={enterKeyHint}
          id={id}
          placeholder={placeholder}
          onDragLeave={(event) => {
            const related = (event.relatedTarget ??
              event.nativeEvent.relatedTarget) as Node | null;
            if (!related || !event.currentTarget.contains(related)) {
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

            const alreadyHandled =
              event.isDefaultPrevented() || event.nativeEvent.defaultPrevented;

            event.preventDefault();
            if (onFiles && !disabled && !alreadyHandled) {
              // A host's document drop listener would add the files again.
              event.stopPropagation();
              onFiles(files);
            }

            return true;
          }}
          onKeyDown={(event) => {
            const isComposing = isComposingKeyEvent(event);

            if (!disabled && !isComposing && typeof event.key === 'string') {
              // Cmd/Ctrl+Shift+V: arm a short raw-paste window without blocking native paste.
              if (
                rawPasteShortcut &&
                (event.metaKey || event.ctrlKey) &&
                event.shiftKey &&
                !event.altKey &&
                event.key.toLowerCase() === 'v'
              ) {
                rawPasteUntilRef.current = performance.now() + 250;
              }

              // Cmd/Ctrl+S: ack-gated Prompt Stash.
              if (
                onStash &&
                (event.metaKey || event.ctrlKey) &&
                !event.altKey &&
                !event.shiftKey &&
                event.key.toLowerCase() === 's'
              ) {
                const currentMessage = toMessage(
                  childrenGet(editor),
                  mentionType
                );

                if (
                  currentMessage.trim().length > 0 ||
                  (pinnedSkills?.length ?? 0) > 0
                ) {
                  event.preventDefault();
                  const accepted = onStash({
                    attachments: [],
                    message: currentMessage,
                    pinnedSkillIds: [...(pinnedSkills ?? EMPTY_PINNED_SKILLS)],
                    slotValues: { ...slotValues },
                  });

                  if (accepted !== false) {
                    editor.update({ history: 'new-batch' }, (tx) =>
                      promptEditorSetMessage(tx, '')
                    );
                  }

                  return true;
                }
              }

              const root = getEditorRootElement(editor);
              const menuOpen = Boolean(root && menuShowsMatch(root));

              // Non-trapping Tab slot jump across declared `{{slot}}` occurrences.
              if (
                slots &&
                slots.length > 0 &&
                !menuOpen &&
                event.key === 'Tab' &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.altKey
              ) {
                const sel = selectionGet(editor);
                const children = childrenGet(editor);
                const fenceStates = getBlockFenceStates(children);
                const slotRanges: Array<{ name: string; range: Range }> = [];

                for (let b = 0; b < children.length; b += 1) {
                  if (fenceStates[b]) continue;
                  const block = children[b];

                  if (!block || !isElementNode(block)) continue;
                  for (let c = 0; c < block.children.length; c += 1) {
                    const child = block.children[c];

                    if (!child || !isTextNode(child)) continue;
                    const found = extractPromptSlots(child.text, slots);

                    for (const slot of found) {
                      slotRanges.push({
                        name: slot.name,
                        range: {
                          anchor: { offset: slot.start, path: [b, c] },
                          focus: { offset: slot.end, path: [b, c] },
                        },
                      });
                    }
                  }
                }

                if (sel && slotRanges.length > 0) {
                  const caret = event.shiftKey
                    ? rangeStart(sel)
                    : rangeEnd(sel);
                  const comparePoints = (
                    a: { offset: number; path: readonly number[] },
                    b: { offset: number; path: readonly number[] }
                  ) => {
                    const bDiff = (a.path[0] ?? 0) - (b.path[0] ?? 0);

                    if (bDiff !== 0) return bDiff;
                    const cDiff = (a.path[1] ?? 0) - (b.path[1] ?? 0);

                    if (cDiff !== 0) return cDiff;

                    return a.offset - b.offset;
                  };
                  const target = event.shiftKey
                    ? [...slotRanges]
                        .reverse()
                        .find((s) => comparePoints(s.range.focus, caret) <= 0)
                    : slotRanges.find(
                        (s) =>
                          comparePoints(s.range.anchor, caret) >= 0 &&
                          !(
                            comparePoints(s.range.anchor, rangeStart(sel)) ===
                              0 &&
                            comparePoints(s.range.focus, rangeEnd(sel)) === 0
                          )
                      );

                  if (target) {
                    event.preventDefault();
                    if (!editor.state.readOnly) {
                      editor.update({ history: 'skip' }, (tx) => {
                        selectionSet(tx, target.range);
                      });
                    }
                    onSlotChange?.(
                      target.name,
                      slotValues?.[target.name] ?? ''
                    );

                    return true;
                  }
                }
              }

              // ArrowUp / ArrowDown chip-preserving Prompt History at draft boundaries.
              if (
                history &&
                history.length > 0 &&
                !menuOpen &&
                (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
                !event.altKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.shiftKey
              ) {
                const sel = selectionGet(editor);
                const startPt = pointsStart(editor, []);
                const endPt = pointsEnd(editor, []);
                const atStart = Boolean(
                  sel &&
                  startPt &&
                  rangeIsCollapsed(sel) &&
                  sel.anchor.offset === startPt.offset &&
                  sel.anchor.path.join(',') === startPt.path.join(',')
                );
                const atEnd = Boolean(
                  sel &&
                  endPt &&
                  rangeIsCollapsed(sel) &&
                  sel.anchor.offset === endPt.offset &&
                  sel.anchor.path.join(',') === endPt.path.join(',')
                );

                const currentHistory =
                  historyStateRef.current ?? createPromptHistoryState();

                if (
                  (event.key === 'ArrowUp' && atStart) ||
                  (event.key === 'ArrowDown' &&
                    atEnd &&
                    currentHistory.index >= 0)
                ) {
                  event.preventDefault();
                  const currentDraft: PromptDraftSnapshot = {
                    attachments: [],
                    message: toMessage(childrenGet(editor), mentionType),
                    pinnedSkillIds: [...(pinnedSkills ?? EMPTY_PINNED_SKILLS)],
                    slotValues: { ...slotValues },
                  };
                  const next = navigatePromptHistory(
                    currentHistory,
                    event.key === 'ArrowUp' ? 'up' : 'down',
                    currentDraft
                  );

                  historyStateRef.current = next.state;
                  editor.update({ history: 'new-batch' }, (tx) =>
                    promptEditorSetMessage(tx, next.draft.message)
                  );

                  return true;
                }
              }
            }

            const isModifiedEnter =
              !disabled &&
              !editor.state.readOnly &&
              !isComposing &&
              event.key === 'Enter' &&
              !event.shiftKey &&
              (event.ctrlKey || event.metaKey || event.altKey);

            if (!isModifiedEnter) {
              if (
                !onKeyDown ||
                event.isDefaultPrevented() ||
                event.nativeEvent.defaultPrevented
              ) {
                return undefined;
              }

              onKeyDown(event);

              return event.isDefaultPrevented() || undefined;
            }

            const root = getEditorRootElement(editor);

            if (root && menuShowsMatch(root)) {
              event.preventDefault();
              event.stopPropagation();

              return true;
            }

            settleInput(editor);
            flushSync(() => reportRef.current());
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
            const isRawPaste =
              Boolean(rawPasteShortcut) &&
              performance.now() <= rawPasteUntilRef.current;

            if (isRawPaste) {
              rawPasteUntilRef.current = 0;
              event.currentTarget.dataset.rawPaste = 'true';
            }
            try {
              if (!disabled) {
                onPaste?.(event);
                if (
                  event.isDefaultPrevented() ||
                  event.nativeEvent.defaultPrevented
                ) {
                  return true;
                }
              }
            } finally {
              if (isRawPaste) {
                delete event.currentTarget.dataset.rawPaste;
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
