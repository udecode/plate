import {
  allowsTransfer,
  type Block,
  blockOf,
  chainAt,
  type Editor,
  type EditorState,
  elementOf,
  type ElementNode,
  getPluginStore,
  hasPlugin,
  isCollapsed,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  point,
  type Point,
  rangeOf,
  type Receipt,
  replace,
  safeUrl,
  select,
  sessionOf,
  span,
  type StateStore,
  type Transaction,
  widthOf,
} from '../../core';
import { sameJson } from '../../core/json';
import { childBeside, plainText, widthOfAll } from '../../core/read';
import { caretAt, flat } from '../../core/rewrite';
import { isEditorFocused, type Mounted, mountsOf } from '../../dom';
import { inlineScanner, type SpanKind } from '../../markdown/grammar/inline';
import { references } from '../../markdown/grammar/text';
import { cleanText } from '../content';
import {
  blockAround,
  blockIn,
  isLocked,
  isWritable,
  lensOf,
  markdownOf,
  shownIn,
  type Target,
} from '../shown';
import type { AIVisibilityLens } from '../types';

type Nodes = readonly NodeJSON[];

export const COPILOT = 'copilot';
const NONE: Nodes = [];

// ---- what people set

interface CompleteCallbacks {
  readonly onError?: (error: Error) => void;
  readonly onFinish?: (prompt: string, completion: string) => void;
}
interface HttpComplete extends CompleteCallbacks {
  /** Answers a POST of `{ prompt, ...body }` with `{ text }` or with text that streams in. */
  readonly api: string;
  readonly body?: Record<string, unknown> | (() => Record<string, unknown>);
  readonly complete?: never;
  readonly credentials?: RequestCredentials;
  readonly fetch?: (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => Promise<Response>;
  readonly headers?: HeadersInit;
  readonly onResponse?: (response: Response) => Promise<void> | void;
}
interface LocalComplete extends CompleteCallbacks {
  readonly api?: never;
  readonly body?: never;
  /** Returns the completion, at once or as it comes in. */
  readonly complete: (
    context: Readonly<{ editor: Editor; prompt: string; signal: AbortSignal }>
  ) => Answer | Promise<Answer>;
  readonly credentials?: never;
  readonly fetch?: never;
  readonly headers?: never;
  readonly onResponse?: never;
}
type Answer = AsyncIterable<string> | string | null | undefined;
/** Where completions come from: an address or a function. */
export type CopilotCompleteOptions = HttpComplete | LocalComplete;

/**
 * A place for a completion. A link or a mention can start or end where text does, so an offset in the text of a block
 * needs an `affinity` to say on which side of it the completion goes. After it when omitted.
 */
export type CopilotCaret =
  | Readonly<{ pos: number; root?: string | undefined }>
  | Readonly<{ key: NodeKey; offset: number; affinity?: 'after' | 'before' }>;

interface Asked {
  readonly editor: Editor;
}
/** Configuration options for the Copilot inline ghost-text plugin. */
export interface CopilotOptions {
  /** What a completion service may see. Pass `allow-all` when nothing in the document is hidden from it. */
  readonly lens: AIVisibilityLens;
  readonly completeOptions: CopilotCompleteOptions;
  /** Whether to ask after an edit or a move of the caret. After a space when omitted. */
  readonly autoTriggerQuery?: (context: Asked) => boolean;
  /** How long to wait before asking, in milliseconds. */
  readonly debounceDelay?: number;
  /** Splits off what one step accepts. The next word when omitted. */
  readonly getNextWord?: (
    context: Readonly<{ text: string }>
  ) => Readonly<{ firstWord: string; remainingText: string }>;
  /** The text around the caret that is sent. Nothing is asked when it is empty. */
  readonly getPrompt?: (context: Asked & { at?: CopilotCaret }) => string;
  /** Draws the completion at the caret. */
  readonly renderGhostText?: (() => unknown) | null;
  /** Whether a completion fits where the caret is. At the end of a block when omitted. */
  readonly triggerQuery?: (context: Asked) => boolean;
}
/** The options and what goes on now. */
export interface CopilotState extends Required<CopilotOptions> {
  /** What the service answered so far. */
  readonly completion: string | null;
  readonly error: Error | null;
  readonly isLoading: boolean;
  readonly suggestionNodeKey: NodeKey | null;
  readonly suggestionNodes: Nodes;
  readonly suggestionText: string | null;
}

// ---- a completion as content

const MARKS: Partial<Record<SpanKind, string>> = {
  bold: 'bold',
  italic: 'italic',
  strike: 'strikethrough',
};
/** Adds to a list, and to the text at its end when that looks the same. */
function push(list: NodeJSON[], node: NodeJSON): void {
  const last = list.at(-1);
  if (
    isTextNode(node) &&
    last &&
    isTextNode(last) &&
    sameJson({ ...last, text: '' }, { ...node, text: '' })
  ) {
    list[list.length - 1] = { ...last, text: last.text + node.text };
    return;
  }
  if (!isTextNode(node) || node.text) list.push(node);
}
const join = (...lists: readonly Nodes[]): Nodes => {
  const out: NodeJSON[] = [];
  for (const node of lists.flat()) push(out, node);
  return out;
};
/** Reads a line of Markdown while it is written, so a mark that is open at the end is a mark. Images are left out. */
function parseLine(
  { schema }: EditorState,
  source: string
): readonly NodeJSON[] {
  const line = cleanText(source.replace(/[\r\n].*$/s, ''));
  const math = !!schema.nodes.inlineEquation;
  const out: NodeJSON[] = [];
  let into = out;
  let images = 0;
  const marks = new Map<string, true>();
  const add = (node: NodeJSON) => {
    if (!images) push(into, node);
  };
  const write = (text: string, isCode = false) =>
    add({
      text,
      ...Object.fromEntries(marks),
      ...(isCode && schema.marks.code && { code: true }),
    });
  inlineScanner(
    { cjk: true, literalStars: true, math, singleDollar: math, strike: true },
    references()
  ).scan(
    line,
    {
      atom({ kind, value }) {
        if (kind === 'math') {
          add({
            type: 'inlineEquation',
            latex: value,
            children: [{ text: '' }],
          });
        } else if (kind !== 'html') {
          write(value, kind === 'code');
        }
      },
      open({ kind }) {
        const mark = MARKS[kind];
        if (mark && schema.marks[mark]) marks.set(mark, true);
        if (kind === 'image') images += 1;
        if (kind === 'link') into = [];
      },
      close({ kind, url }) {
        const mark = MARKS[kind];
        if (mark) marks.delete(mark);
        if (kind === 'image') images -= 1;
        if (kind !== 'link') return;
        const children = into;
        into = out;
        const isLink = schema.nodes.link?.inline && url && safeUrl(url);
        if (isLink && children.length) add({ type: 'link', url, children });
        else children.forEach(add);
      },
      text: (from, to) => write(line.slice(from, to)),
    },
    'text'
  );
  return out;
}

/** Reads a line for a place. A link cannot be in a link, so one that is written there gives its text. */
function lineAt(state: EditorState, source: string, at: Point): Nodes {
  const nodes = parseLine(state, source);
  const isInLink = chainAt(state, at).some(({ node }) => node.type === 'link');
  if (!isInLink) return nodes;
  return join(
    nodes.flatMap((node): Nodes =>
      node.type === 'link' ? (node.children ?? []) : [node]
    )
  );
}

const ATOM = '\uFFFC';
/** One character for each letter and each element. */
const lineOf = (nodes: Nodes): string =>
  nodes.map((node) => (isTextNode(node) ? node.text : ATOM)).join('');
function split(nodes: Nodes, at: number): readonly [Nodes, Nodes] {
  let left = at;
  const head: NodeJSON[] = [];
  const tail: NodeJSON[] = [];
  for (const node of nodes) {
    if (!isTextNode(node)) (left > 0 ? head : tail).push(node);
    else {
      push(head, { ...node, text: node.text.slice(0, Math.max(0, left)) });
      push(tail, { ...node, text: node.text.slice(Math.max(0, left)) });
    }
    left -= isTextNode(node) ? node.text.length : 1;
  }
  return [head, tail];
}

let words: Intl.Segmenter | undefined;
/**
 * The next word with the space before it and the punctuation after it, as the languages of the text have words.
 *
 * @internal
 */
export function nextWord(text: string): string {
  const lead = /^\s*/.exec(text)?.[0].length ?? 0;
  let end = lead;
  let hasWord = false;
  words ??= new Intl.Segmenter(undefined, { granularity: 'word' });
  for (const { isWordLike, segment } of words.segment(text.slice(lead))) {
    if (!segment.trim() || (isWordLike && hasWord)) break;
    hasWord ||= !!isWordLike;
    end += segment.length;
  }
  return text.slice(0, end);
}

// ---- the text around it

const SIBLINGS = 3;
const [BEFORE, AFTER] = [2000, 1000];

const isCode = ({ schema }: EditorState, { type }: ElementNode): boolean =>
  type === 'codeBlock' || schema.nodes[type]?.allowMarks?.length === 0;
/** Whether the locks let a person type in a block. */
const isOpen = (state: EditorState, { at, end, node, root }: Block): boolean =>
  !isLocked(node) &&
  chainAt(state, point(at + 1, root)).every(
    (around) => around.node.locked !== true
  ) &&
  allowsTransfer(state, 'cut', span(at, end + 1, root));
/** The block that starts at a position. */
function blockFrom(
  state: EditorState,
  at: number,
  root: string | undefined
): Block | null {
  for (const [key, { pos }] of state.doc.nodes(span(at, at + 1, root))) {
    if (pos === at) return elementOf(state, key);
  }
  return null;
}

/** Finds the block of text of a place, and the position in it. Null when it is not in one. */
function placeIn(
  state: EditorState,
  at: CopilotCaret | undefined
): readonly [Block, Point] | null {
  let place: Point | null = null;
  if (!at) {
    const range = rangeOf(state.selection);
    if (range && isCollapsed(range)) place = range.focus;
  } else if ('offset' in at) {
    const { affinity = 'after', offset } = at;
    const block = blockOf(state, at.key);
    if (
      block &&
      Number.isInteger(offset) &&
      offset >= 0 &&
      offset <= flat(block.node).length &&
      (affinity === 'after' || affinity === 'before')
    ) {
      const { node, root } = block;
      place = point(block.at + caretAt(state, node, offset, affinity), root);
    }
  } else if (
    Number.isInteger(at.pos) &&
    at.pos >= 0 &&
    at.pos <= state.doc.size(at.root)
  ) {
    place = point(at.pos, at.root);
  }
  if (!place) return null;
  const block = blockOf(state, place);
  return block && place.pos >= block.start && place.pos <= block.end
    ? [block, place]
    : null;
}

const contentIn = (
  { doc }: EditorState,
  from: number,
  to: number,
  root: string | undefined
): Nodes => doc.slice(span(from, to, root)).value.children;
/** Part of a block as Markdown, where a space at an end stays one and not its code. */
const partOf = (editor: Editor, node: ElementNode, children: Nodes): string =>
  children.length
    ? markdownOf(editor, [{ ...node, children }]).replaceAll('&#x20;', ' ')
    : '';

/** The text around a place, as a lens shows it. Empty where the lens or a lock keeps completions out. */
function promptAt(
  editor: Editor,
  option: AIVisibilityLens,
  at?: CopilotCaret
): string {
  const { state } = sessionOf(editor);
  const [block, place] = placeIn(state, at) ?? [];
  if (!block || !place || isCode(state, block.node) || !isOpen(state, block)) {
    return '';
  }
  const { root } = block;
  const view = shownIn(state, lensOf(editor, option));
  const shownOf = ({ key, node }: Block): Target | null => {
    const top = blockAround(view, key);
    if (!top || top.key === key) return top;
    // What is around the block shows it as it is stored, or its id says which of the shown blocks it is.
    if (top.key) return { ...top, key, node };
    return typeof node.id === 'string' ? blockIn(view, node.id, root) : null;
  };
  const shown = shownOf(block);
  if (!shown || !isWritable(editor, view, shown)) return '';
  const near = (side: -1 | 1): string[] => {
    const found: string[] = [];
    let pos = side < 0 ? block.at : block.end + 1;
    while (found.length < SIBLINGS) {
      const next = childBeside(state, point(pos, root), side);
      if (!next) break;
      pos = side < 0 ? next.at : next.at + widthOf(state, next.node);
      const beside = blockFrom(state, next.at, root);
      if (!beside || isCode(state, beside.node) || !isOpen(state, beside)) {
        continue;
      }
      const target = shownOf(beside);
      const text = target && markdownOf(editor, [target.node]);
      if (text) found.push(text);
    }
    return found;
  };
  const paragraph = { type: 'paragraph', children: [] };
  const own = partOf(
    editor,
    block.node,
    contentIn(state, block.start, place.pos, root)
  );
  const rest = partOf(
    editor,
    paragraph,
    contentIn(state, place.pos, block.end, root)
  );
  const prefix = [...near(-1).reverse(), own].join('\n\n');
  const suffix = [...(rest ? [rest] : []), ...near(1)].join('\n\n');
  if (!prefix.trim() && !suffix.trim()) return '';
  const lines = [
    '<prefix>',
    cleanText(prefix.slice(-BEFORE)),
    '</prefix>',
    ...(suffix
      ? ['<suffix>', cleanText(suffix.slice(0, AFTER)), '</suffix>']
      : []),
  ];
  return lines.join('\n');
}

// ---- the answer of a service

const faultOf = (options: CopilotCompleteOptions | undefined): string | null =>
  options?.api && options.complete
    ? 'CopilotPlugin takes completeOptions.api or completeOptions.complete, not both.'
    : options?.api || options?.complete
      ? null
      : 'CopilotPlugin needs completeOptions.api or completeOptions.complete.';

type Part = Readonly<{ done?: boolean | undefined; value?: unknown }>;
type Reading = Readonly<{
  next(): Part | Promise<Part>;
  return?(): unknown;
}>;
const JSON_TYPE = 'application/json';
/** Asks for a completion. Null when `signal` ended it. */
async function ask(
  options: CopilotCompleteOptions,
  context: Readonly<{ editor: Editor; prompt: string; signal: AbortSignal }>
): Promise<Reading | null> {
  const { prompt, signal } = context;
  if (options.complete) {
    const answer = await options.complete(context);
    return typeof answer === 'object' && answer
      ? answer[Symbol.asyncIterator]()
      : [answer ?? ''].values();
  }
  const { api, body, credentials, headers, onResponse } = options;
  const sent = new Headers(headers);
  if (!sent.has('content-type')) sent.set('content-type', JSON_TYPE);
  const response = await (options.fetch ?? fetch)(api, {
    body: JSON.stringify({
      prompt,
      ...(typeof body === 'function' ? body() : body),
    }),
    credentials,
    headers: sent,
    method: 'POST',
    signal,
  });
  const drop = () => void response.body?.cancel().catch(() => {});
  if (!signal.aborted) await onResponse?.(response);
  if (signal.aborted) {
    drop();
    return null;
  }
  if (!response.ok) {
    throw new Error(
      (await response.text()) || 'Failed to fetch the completion response.'
    );
  }
  if (response.headers.get('content-type')?.includes(JSON_TYPE)) {
    const answer = (await response.json()) as { text?: unknown } | null;
    return [typeof answer?.text === 'string' ? answer.text : ''].values();
  }
  const reader = response.body
    ?.pipeThrough(new TextDecoderStream())
    .getReader();
  return reader
    ? { next: () => reader.read(), return: () => reader.cancel() }
    : [''].values();
}

// ---- one editor

/** A completion and its place. It holds while nothing else changes in its block and the caret stays with it. */
interface Ghost {
  readonly key: NodeKey;
  readonly nodes: Nodes;
  readonly pos: number;
  readonly root: string | undefined;
  /** The start of the completion that is in the document by now. */
  readonly taken: Nodes;
}
interface Held {
  readonly ghost: Ghost | null;
  /** The state that its position is from. */
  readonly state: EditorState;
}
interface Request {
  readonly control: AbortController;
  source: string;
}

/** Whether a view takes input. Its element says so before React has drawn it. */
export const takesInput = ({ host }: Mounted): boolean =>
  !host.matches('[aria-disabled=true],[contenteditable=false]');

const caretOf = ({ selection }: EditorState): Point | null => {
  const range = rangeOf(selection);
  return range && isCollapsed(range) ? range.focus : null;
};
/** The completion after an edit. Letters that it starts with are taken from it, and any other change ends it. */
function follow({ ghost, state }: Held, next: EditorState): Ghost | null {
  if (!ghost || state === next) return ghost;
  const { key, root } = ghost;
  const [was, now] = [elementOf(state, key), elementOf(next, key)];
  if (!was || !now) return null;
  const pos = now.start + ghost.pos - was.start;
  const caret = caretOf(next);
  const isThere = caretOf(state)?.pos === ghost.pos;
  const moved = { ...ghost, pos };
  if (sameJson(was.node, now.node)) {
    return isThere && (caret?.pos !== pos || caret.root !== root)
      ? null
      : moved;
  }
  const typed = now.end - now.start - (was.end - was.start);
  if (!isThere || typed <= 0 || caret?.pos !== pos + typed) return null;
  const part = (from: EditorState, low: number, high: number) =>
    contentIn(from, low, high, root);
  const [head, nodes] = split(ghost.nodes, typed);
  return sameJson(part(next, pos, caret.pos), head) &&
    sameJson(part(state, was.start, ghost.pos), part(next, now.start, pos)) &&
    sameJson(part(state, ghost.pos, was.end), part(next, caret.pos, now.end))
    ? { ...ghost, nodes, pos: caret.pos, taken: join(ghost.taken, head) }
    : null;
}

const promptBoxOf = (
  editor: Editor
): Readonly<{
  /** Whether the app is putting a text into it. */
  isReceiving?: boolean;
  isTriggerActive?: (editor: Editor) => boolean;
}> =>
  hasPlugin(editor, 'prompt_editor')
    ? getPluginStore(editor, 'prompt_editor').get()
    : {};
/** Whether the inline AI is open, or a prompt box is at something that Copilot would talk over. */
function isTaken(editor: Editor): boolean {
  if (hasPlugin(editor, 'ai')) {
    const { isOpen: isMenu, status } = getPluginStore(editor, 'ai').get();
    if (isMenu || (status && status !== 'idle')) return true;
  }
  const { isReceiving, isTriggerActive } = promptBoxOf(editor);
  return !!isReceiving || !!isTriggerActive?.(editor);
}

const IDLE = {
  isLoading: false,
  suggestionNodeKey: null,
  suggestionNodes: NONE,
  suggestionText: null,
} as const;
/** What the options are when nobody sets them, with nothing going on. */
export const copilotState = {
  ...IDLE,
  autoTriggerQuery: ({ editor }) => {
    const block = blockOf(editor);
    return (
      !!block &&
      !isCode(editor.state, block.node) &&
      plainText(editor.state, block.node).endsWith(' ')
    );
  },
  completion: null,
  debounceDelay: 0,
  error: null,
  getNextWord: ({ text }) => {
    const firstWord = nextWord(text);
    return { firstWord, remainingText: text.slice(firstWord.length) };
  },
  getPrompt: ({ at, editor }) =>
    promptAt(editor, storeOf(editor).get('lens'), at),
  renderGhostText: null,
  triggerQuery: ({ editor }) => {
    const [block, place] = placeIn(editor.state, undefined) ?? [];
    return (
      !!block &&
      place?.pos === block.end &&
      !isCode(editor.state, block.node) &&
      isOpen(editor.state, block)
    );
  },
} satisfies Omit<CopilotState, 'completeOptions' | 'lens'>;

export const storeOf = (editor: Editor): StateStore<CopilotState> =>
  getPluginStore(editor, COPILOT) as unknown as StateStore<CopilotState>;

function start(editor: Editor) {
  const store = storeOf(editor);
  let held: Held = { ghost: null, state: editor.state };
  let request: Request | null = null;
  /** What commands of a transaction did that may still be rolled back. */
  let staged: (Held & { id: number; isDone: boolean; tx: Transaction }) | null =
    null;
  let count = 0;
  let hasView = false;
  let isComposing = false;
  let stopWaiting: (() => void) | null = null;

  const views = () => {
    const all = [...mountsOf(editor)];
    hasView ||= all.length > 0;
    return all;
  };
  const isReady = (): boolean => {
    const all = views();
    return (
      controllers.get(editor) === self &&
      !editor.readOnly &&
      (!hasView || all.some(takesInput)) &&
      !isTaken(editor)
    );
  };
  const hold = (ghost: Ghost | null): void => {
    held = { ghost, state: editor.state };
    const nodes = ghost?.nodes ?? NONE;
    if (!ghost || !nodes.length) {
      const { isLoading: _, ...none } = IDLE;
      store.set(none);
      return;
    }
    store.set({
      suggestionNodeKey: ghost.key,
      suggestionNodes: nodes,
      suggestionText: nodes
        .map((node) => plainText(editor.state, node))
        .join(''),
    });
  };
  const endRequest = (): void => {
    stopWaiting?.();
    const last = request;
    request = null;
    last?.control.abort();
    store.set({ isLoading: false });
  };
  const stop = (): void => {
    endRequest();
    hold(null);
  };
  const reject = (): void => {
    stop();
    store.set({ completion: null });
  };

  /** Shows what has come in. False when it no longer fits what was accepted of it. */
  const show = ({ source }: Request): boolean => {
    const { ghost } = held;
    if (!ghost) return false;
    const { pos, root, taken } = ghost;
    const [head, nodes] = split(
      lineAt(editor.state, source, point(pos, root)),
      lineOf(taken).length
    );
    if (!sameJson(head, taken)) return false;
    hold({ ...ghost, nodes });
    return true;
  };
  const run = async (at?: CopilotCaret): Promise<boolean> => {
    const { completeOptions, getPrompt, isLoading, triggerQuery } = store.get();
    if (isLoading || isComposing || !isReady()) return false;
    if (!at && !triggerQuery({ editor })) return false;
    const [block, place] = placeIn(editor.state, at) ?? [];
    const prompt = block && getPrompt({ editor, ...(at && { at }) });
    if (!prompt || !isOpen(editor.state, block)) return false;
    const fault = faultOf(completeOptions);
    if (fault) {
      store.set({ error: new Error(fault) });
      return false;
    }
    stop();
    const { key, root } = block;
    hold({ key, nodes: NONE, pos: place?.pos ?? block.end, root, taken: NONE });
    const own: Request = { control: new AbortController(), source: '' };
    request = own;
    store.set({ completion: '', error: null, isLoading: true });
    const { signal } = own.control;
    const isOn = () => request === own && !signal.aborted && isReady();
    let reading: Reading | null = null;
    const close = () => {
      const last = reading;
      reading = null;
      void Promise.resolve()
        .then(() => last?.return?.())
        .catch(() => {});
    };
    signal.addEventListener('abort', close, { once: true });
    try {
      reading = await ask(completeOptions, { editor, prompt, signal });
      while (reading) {
        const { done, value } = await reading.next();
        if (!isOn()) {
          close();
          break;
        }
        if (done) reading = null;
        else if (typeof value === 'string' && value) {
          const [line = ''] = value.split(/[\r\n]/, 1);
          own.source += line;
          store.set({ completion: own.source });
          if (!show(own)) stop();
          if (line !== value) close();
        }
      }
      if (!isOn()) {
        if (request === own) stop();
        return false;
      }
      completeOptions.onFinish?.(prompt, own.source);
      return true;
    } catch (error) {
      if (!isOn() || (error as Error | null)?.name === 'AbortError') {
        return false;
      }
      const failure = error instanceof Error ? error : new Error(String(error));
      store.set({ error: failure });
      completeOptions.onError?.(failure);
      return false;
    } finally {
      signal.removeEventListener('abort', close);
      if (request === own) {
        request = null;
        store.set({ isLoading: false });
        if (!held.ghost?.nodes.length) hold(null);
      }
    }
  };
  /** Asks after the time that was set, unless something ends the wait. */
  const trigger = (at?: CopilotCaret): Promise<boolean> => {
    stopWaiting?.();
    const { debounceDelay } = store.get();
    if (!(debounceDelay > 0)) return run(at);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        stopWaiting = null;
        resolve(run(at));
      }, debounceDelay);
      stopWaiting = () => {
        clearTimeout(timer);
        stopWaiting = null;
        resolve(false);
      };
    });
  };

  const stage = (tx: Transaction, ghost: Ghost | null, isDone = false) => {
    count += 1;
    staged = { ghost, id: count, isDone, state: tx.state, tx };
    tx.emit(COPILOT, count);
  };
  const ghostIn = (tx: Transaction): Ghost | null =>
    follow(staged?.tx === tx ? staged : held, tx.state);

  const self = {
    accept(tx: Transaction, isWord = false): boolean {
      const ghost = ghostIn(tx);
      const block = ghost && elementOf(tx, ghost.key);
      if (!ghost?.nodes.length || !block) return false;
      if (editor.readOnly || !isOpen(tx.state, block)) {
        stage(tx, null);
        return false;
      }
      let size = Number.POSITIVE_INFINITY;
      if (isWord) {
        const line = lineOf(ghost.nodes);
        const [text = ''] = line.split(ATOM, 1);
        size =
          text.trim() || text === line
            ? store.get('getNextWord')({ text }).firstWord.length
            : text.length + 1;
        // The last word can still get more letters.
        if (!size || (request && size >= line.length)) return false;
      }
      const [head, nodes] = split(ghost.nodes, size);
      const { pos, root } = ghost;
      const to = pos + widthOfAll(tx.state, head);
      replace(tx, pos, pos, root, head);
      select(tx, point(to, root));
      tx.marks({});
      const taken = join(ghost.taken, head);
      stage(tx, { ...ghost, nodes, pos: to, taken }, !isWord);
      return true;
    },
    /** The place of the completion in a state of the document. */
    at(state: EditorState): Point | null {
      const ghost = follow(held, state);
      return ghost?.nodes.length ? point(ghost.pos, ghost.root) : null;
    },
    /** Nothing is completed while an input method writes. */
    compose(isOn: boolean): void {
      isComposing = isOn;
      stop();
    },
    /** A view goes away or is turned off. What no other view shows ends with it. */
    leave(mounted: Mounted): void {
      const at = held.ghost ?? caretOf(editor.state);
      const isShown =
        at &&
        views().some(
          (each) =>
            each !== mounted &&
            takesInput(each) &&
            each.view.toDOM(point(at.pos, at.root))
        );
      if (!isShown) stop();
    },
    onCommit(receipt: Receipt): void {
      const { effects, origin } = receipt.change;
      const { after, before } = receipt;
      const id = effects.findLast(({ key }) => key === COPILOT)?.value;
      const own = staged?.id === id ? staged : null;
      const from = own ?? held;
      staged = null;
      if (from.ghost) {
        const ghost = follow(from, after);
        if (!ghost || own?.isDone || isTaken(editor)) reject();
        else if (ghost.nodes.length || request) hold(ghost);
        else hold(null);
      } else if (own) reject();
      const isMoved = !sameJson(before.selection, after.selection);
      if (isMoved && origin !== 'remote') stopWaiting?.();
      if (!isMoved || origin !== 'user' || own || isComposing) return;
      if (promptBoxOf(editor).isReceiving) return;
      // The commit is still being told. A menu that it completed is open until everybody has heard of it.
      queueMicrotask(() => {
        if (editor.state !== after || isComposing) return;
        views();
        if (hasView && !isEditorFocused(editor)) return;
        const { autoTriggerQuery, suggestionNodes } = store.get();
        if (suggestionNodes.length || isTaken(editor)) return;
        if (autoTriggerQuery({ editor })) void trigger();
      });
    },
    reject(tx: Transaction): boolean {
      if (!ghostIn(tx) && !request) return false;
      stage(tx, null);
      return true;
    },
    set(
      tx: Transaction,
      {
        at,
        key,
        text,
      }: Readonly<{ at?: CopilotCaret; key?: NodeKey | null; text: string }>
    ): boolean {
      const { state } = tx;
      const [there, place] = placeIn(state, at) ?? [];
      const wanted = key ?? ghostIn(tx)?.key ?? there?.key;
      const isThere = there && (at || there.key === wanted);
      const block = isThere ? there : wanted && blockOf(state, wanted);
      if (!block || !isOpen(state, block)) return false;
      const pos = (isThere && place?.pos) || block.end;
      const { root } = block;
      const nodes = lineAt(state, text, point(pos, root));
      stage(
        tx,
        nodes.length ? { key: block.key, nodes, pos, root, taken: NONE } : null
      );
      return true;
    },
    stop,
    trigger,
  };
  return self;
}
type Copilot = ReturnType<typeof start>;

const controllers =
  /*#__PURE__*/
  new WeakMap<Editor, Copilot>();
/** What runs completions in an editor. Null when it has no Copilot. */
export const copilotIn = (editor: Editor): Copilot | null =>
  controllers.get(editor) ?? null;
/** Starts Copilot in an editor. The result ends it. */
export function mountCopilot(editor: Editor): () => void {
  if (!storeOf(editor).get('lens')) {
    throw new TypeError(
      'CopilotPlugin needs a lens. Pass "allow-all" when nothing in the document is hidden from the service.'
    );
  }
  const own = start(editor);
  controllers.set(editor, own);
  const stopListening = editor.subscribe((receipt) => own.onCommit(receipt));
  return () => {
    stopListening();
    own.stop();
    if (controllers.get(editor) === own) controllers.delete(editor);
  };
}
