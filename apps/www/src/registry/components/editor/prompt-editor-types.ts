'use client';

import type {
  PromptChipKind,
  PromptCite,
  PromptEditorItem,
  PromptSlotSpec,
} from 'platejs/agent/prompt';
import type { CopilotCompleteOptions } from 'platejs/ai/react';
import * as React from 'react';

import type { CommandArgument } from './command-arguments';
import type { MentionPreviewElement } from './mention';
import type { PromptCiteSourceAnchor } from './prompt-cite-dom';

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
    item: { kind?: PromptChipKind; label?: string; ref: string },
    options?: { focus?: boolean; trailingSpace?: boolean }
  ) => boolean;
  /**
   * Inserts plain text at the caret (or the end), spacing it from prior text.
   * `typed` focuses and opens any matching `$` / `@` / `#` / `/` combobox.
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

export type OpenCiteCommentState = {
  citeKey: string;
  removeOnCancel?: {
    addedLeadingSpace: boolean;
    addedTrailingSpace: boolean;
  };
  sourceAnchor?: PromptCiteSourceAnchor;
};

/** Caret boundary and menu state passed to `PromptEditor`'s `onKeyDown` handler. */
export type PromptEditorKeyDownInfo = Readonly<{
  readonly atEnd: boolean;
  readonly atStart: boolean;
  readonly menuOpen: boolean;
}>;

/** Props accepted by `PromptEditor`. */
export type PromptEditorProps = {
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
  onKeyDown?: (
    event: React.KeyboardEvent<HTMLDivElement>,
    info?: PromptEditorKeyDownInfo
  ) => void;
  /**
   * Runs synchronously before `onFiles` and editor paste when the field is not
   * disabled. Call `event.preventDefault()` to claim large plain-text pastes
   * (e.g. folding them into attachment files) or custom clipboard payloads.
   */
  onPaste?: (
    event: React.ClipboardEvent<HTMLDivElement>,
    info?: { readonly rawPaste: boolean }
  ) => void;
  /** Called when the user pins a `$` skill via `Alt+Enter` or the Pin button. */
  onPinSkill?: (skill: PromptSkill) => void;
  /** Called when a declared slot value is updated from the composer. */
  onSlotChange?: (name: string, value: string) => void;
};

export type PromptEditorCallbacks = {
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

export const PromptEditorRuntimeContext =
  React.createContext<PromptEditorCallbacks | null>(null);

export const EMPTY_ITEMS: readonly PromptEditorItem[] = [];
export const EMPTY_SOURCES: readonly PromptContextSource[] = [];
export const EMPTY_COMMANDS: readonly PromptCommand[] = [];
export const EMPTY_SKILLS: readonly PromptSkill[] = [];
export const EMPTY_SLOTS: readonly PromptSlotSpec[] = [];
export const EMPTY_PINNED_SKILLS: readonly string[] = [];
export const DEFAULT_COMPLETION_DEBOUNCE_MS = 300;
export const DEFAULT_SEARCH_TIMEOUT_MS = 5000;
export const MENTION_PREVIOUS_CHAR_PATTERN = /^$|^[\s"']$/;
export const SKILL_TRIGGERS = ['$', '¥', '￥', '＄'] as const;
export const REF_QUERY_PATTERN = /[a-zA-Z0-9._:/-]/;

const FUNCTION_IDS = new WeakMap<(...args: never[]) => unknown, number>();
let nextFunctionId = 0;

export const getFunctionId = (fn?: (...args: never[]) => unknown): string => {
  if (!fn) return 'static';

  const existing = FUNCTION_IDS.get(fn);

  if (existing !== undefined) return String(existing);

  nextFunctionId += 1;
  FUNCTION_IDS.set(fn, nextFunctionId);

  return String(nextFunctionId);
};
