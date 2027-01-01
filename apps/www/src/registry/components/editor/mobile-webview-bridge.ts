import {
  BlockquotePlugin,
  blockquoteToggle,
  blocksIn,
  BoldPlugin,
  chainAt,
  CodePlugin,
  type Editor,
  type EditorState,
  hasEdits,
  hasPlugin,
  headingLevel,
  HeadingPlugin,
  headingToggle,
  HighlightPlugin,
  historyOf,
  isBasicMarkActive,
  ItalicPlugin,
  listClear,
  listIsActive,
  ListPlugin,
  listToggle,
  type NodeJSON,
  pluginElementType,
  point,
  type Point,
  rangeOf,
  rootsReplace,
  selectionOf,
  setProps,
  span,
  type Span,
  StrikethroughPlugin,
  toggleBasicMark,
  UnderlinePlugin,
  valueOf,
} from 'platejs';
import { blurEditor, focusEditor } from 'platejs/dom';

export type MobileHostToEditorMessage =
  | {
      authToken?: string;
      readOnly?: boolean;
      type: 'init';
      value: readonly NodeJSON[];
    }
  | { args?: unknown; id: string; name: string; type: 'command' }
  | { bottom: number; type: 'setInset' };

export type MobileEditorStateSnapshot = {
  active: Record<string, boolean>;
  canRedo: boolean;
  canUndo: boolean;
  readOnly: boolean;
  selection: Span | null;
};

export type MobileDocumentChangeJson = Readonly<{
  records?: Readonly<Record<string, unknown>>;
  steps?: readonly unknown[];
  version: 4;
}>;

export type MobileEditorToHostMessage =
  | { type: 'ready' }
  | ({ type: 'state' } & MobileEditorStateSnapshot)
  | {
      change?: MobileDocumentChangeJson;
      remote?: boolean;
      type: 'change';
      value: readonly NodeJSON[];
    }
  | { error?: string; id: string; ok: boolean; type: 'result' };

export type MobileBridgeCommandHandler = (
  editor: Editor,
  args: unknown
) => Promise<void> | void;
export type MobileBridgeTransport = {
  postMessage: (serialized: string) => void;
};
export type MobileBridgeHandle = {
  dispose: () => void;
  flushState: () => void;
  receive: (raw: unknown) => void;
};

export type AttachEditorMobileBridgeOptions = {
  commands?: Record<string, MobileBridgeCommandHandler>;
  insetTarget?: HTMLElement | null;
  onAuthToken?: (token: string | undefined) => void;
  onInsetChange?: (bottom: number) => void;
  onReadOnlyChange?: (readOnly: boolean) => void;
  readActive?: (editor: Editor) => Record<string, boolean>;
  stateCoalesceMs?: number;
  transport?: MobileBridgeTransport;
  webkitHandlerName?: string;
};

export type MobileBridgeHostOptions = {
  authToken?: string;
  initialInsetBottom?: number;
  initialValue: readonly NodeJSON[];
  onChange?: (
    value: readonly NodeJSON[],
    meta?: Readonly<{ change?: MobileDocumentChangeJson; remote?: boolean }>
  ) => void;
  onReady?: () => void;
  onState?: (state: MobileEditorStateSnapshot) => void;
  readOnly?: boolean;
  send: (message: MobileHostToEditorMessage) => void;
};

type WebViewBridgeWindow = Window & {
  AndroidEditorBridge?: MobileBridgeTransport;
  ReactNativeWebView?: MobileBridgeTransport;
  __editorMobileBridge?: { receive: (raw: unknown) => void };
  webkit?: { messageHandlers?: Record<string, MobileBridgeTransport> };
};

const MARK_PLUGINS = new Map<string, typeof BoldPlugin>([
  ['bold', BoldPlugin],
  ['code', CodePlugin],
  ['highlight', HighlightPlugin],
  ['italic', ItalicPlugin],
  ['strikethrough', StrikethroughPlugin],
  ['underline', UnderlinePlugin],
]);

const LIST_COMMANDS = new Map<string, 'bulleted' | 'numbered' | 'task'>([
  ['bulletedList', 'bulleted'],
  ['numberedList', 'numbered'],
  ['todoList', 'task'],
]);

const HEADING_COMMAND_RE = /^h([1-6])$/;
const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const syncRootChildren = (
  list: readonly NodeJSON[],
  before: EditorState,
  after: EditorState
): readonly NodeJSON[] => {
  const ranges = after.doc.splices(before.doc);
  if (ranges.length === 0) return list;
  const next = [...list];
  for (let s = ranges.length - 1; s >= 0; s -= 1) {
    const [from, to, start, end] = ranges[s];
    const added: NodeJSON[] = [];
    for (let i = start; i < end; i += 1) {
      const at = after.doc.point([i], 0);
      const blk = at
        ? after.doc.blocks(span(at.pos, at.pos + 1))[0]
        : undefined;
      if (blk) added.push(blk.node);
    }
    next.splice(from, to - from, ...added);
  }
  return next;
};

const decodeEnvelope = (raw: unknown): Record<string, unknown> | null => {
  if (typeof raw !== 'string') return isRecord(raw) ? raw : null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const parseMobileHostMessage = (
  raw: unknown
): MobileHostToEditorMessage | null => {
  const data = decodeEnvelope(raw);
  if (!data || typeof data.type !== 'string') return null;
  if (data.type === 'init' && Array.isArray(data.value)) {
    return {
      authToken:
        typeof data.authToken === 'string' ? data.authToken : undefined,
      readOnly: typeof data.readOnly === 'boolean' ? data.readOnly : undefined,
      type: 'init',
      value: data.value as readonly NodeJSON[],
    };
  }
  if (
    data.type === 'command' &&
    typeof data.id === 'string' &&
    typeof data.name === 'string'
  ) {
    return { args: data.args, id: data.id, name: data.name, type: 'command' };
  }
  if (
    data.type === 'setInset' &&
    typeof data.bottom === 'number' &&
    Number.isFinite(data.bottom) &&
    data.bottom >= 0
  ) {
    return { bottom: data.bottom, type: 'setInset' };
  }
  return null;
};

const parsePoint = (value: unknown): Point | null => {
  if (!isRecord(value) || typeof value.pos !== 'number') {
    return null;
  }

  const assoc = value.assoc === -1 || value.assoc === 1 ? value.assoc : 1;
  const root = typeof value.root === 'string' ? value.root : undefined;

  return point(value.pos, root, assoc);
};

const parseRange = (value: unknown): Span | null => {
  if (!isRecord(value)) return null;

  const anchor = parsePoint(value.anchor);
  const focus = parsePoint(value.focus);

  return anchor && focus ? { anchor, focus } : null;
};

const parseDocumentChangeJson = (
  value: unknown
): MobileDocumentChangeJson | undefined => {
  if (!isRecord(value) || value.version !== 4) return undefined;
  if (value.steps !== undefined && !Array.isArray(value.steps)) {
    return undefined;
  }
  if (value.records !== undefined && !isRecord(value.records)) {
    return undefined;
  }
  return {
    ...(value.records !== undefined ? { records: value.records } : {}),
    ...(value.steps !== undefined ? { steps: value.steps } : {}),
    version: 4,
  };
};

export const parseMobileEditorMessage = (
  raw: unknown
): MobileEditorToHostMessage | null => {
  const data = decodeEnvelope(raw);
  if (!data || typeof data.type !== 'string') return null;
  if (data.type === 'ready') return { type: 'ready' };
  if (data.type === 'change' && Array.isArray(data.value)) {
    const change = parseDocumentChangeJson(data.change);
    return {
      ...(change ? { change } : {}),
      ...(data.remote === true ? { remote: true } : {}),
      type: 'change',
      value: data.value as readonly NodeJSON[],
    };
  }
  if (
    data.type === 'result' &&
    typeof data.id === 'string' &&
    typeof data.ok === 'boolean'
  ) {
    return {
      error: typeof data.error === 'string' ? data.error : undefined,
      id: data.id,
      ok: data.ok,
      type: 'result',
    };
  }
  if (
    data.type === 'state' &&
    isRecord(data.active) &&
    typeof data.canUndo === 'boolean' &&
    typeof data.canRedo === 'boolean' &&
    typeof data.readOnly === 'boolean'
  ) {
    return {
      active: data.active as Record<string, boolean>,
      canRedo: data.canRedo,
      canUndo: data.canUndo,
      readOnly: data.readOnly,
      selection: parseRange(data.selection),
      type: 'state',
    };
  }
  return null;
};

export const encodeHostMessageForInjectJavaScript = (
  message: MobileHostToEditorMessage
): string => {
  const literal = JSON.stringify(JSON.stringify(message))
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
  return `window.__editorMobileBridge&&window.__editorMobileBridge.receive(${literal});true;`;
};

const resolveNativeTransport = (
  webkitHandlerName: string
): MobileBridgeTransport | null => {
  if (typeof window === 'undefined') return null;
  const hostWindow = window as WebViewBridgeWindow;
  return (
    hostWindow.ReactNativeWebView ??
    hostWindow.webkit?.messageHandlers?.[webkitHandlerName] ??
    hostWindow.AndroidEditorBridge ??
    null
  );
};

export const readMobileEditorState = (
  editor: Editor,
  readActive?: (editor: Editor) => Record<string, boolean>
): MobileEditorStateSnapshot => {
  const { readOnly } = editor;
  const selRange = rangeOf(selectionOf(editor));
  const active: Record<string, boolean> = {};

  for (const [name, plugin] of MARK_PLUGINS) {
    active[name] = hasPlugin(editor, plugin) && isBasicMarkActive(editor, name);
  }
  const ancestors = selRange ? chainAt(editor, selRange.focus) : [];
  const lowest = [...ancestors]
    .reverse()
    .find((blk) => editor.state.schema.nodes[blk.node.type]?.inline !== true);
  const level =
    hasPlugin(editor, HeadingPlugin) && lowest
      ? headingLevel(editor, lowest.node)
      : undefined;
  active.h1 = level === 1;
  active.h2 = level === 2;
  active.h3 = level === 3;
  const blockquoteType = hasPlugin(editor, BlockquotePlugin)
    ? pluginElementType(editor, BlockquotePlugin)
    : null;
  active.blockquote =
    blockquoteType !== null &&
    ancestors.some((blk) => blk.node.type === blockquoteType);
  for (const [name, listType] of LIST_COMMANDS) {
    active[name] =
      hasPlugin(editor, ListPlugin) && listIsActive(editor, { type: listType });
  }

  const history = historyOf(editor);

  return {
    active: readActive ? { ...active, ...readActive(editor) } : active,
    canRedo: !readOnly && (history?.canRedo ?? false),
    canUndo: !readOnly && (history?.canUndo ?? false),
    readOnly,
    selection: selRange
      ? { anchor: selRange.anchor, focus: selRange.focus }
      : null,
  };
};

const runBuiltinCommand = (
  editor: Editor,
  name: string,
  args: unknown
): boolean => {
  if (name === 'focus' || name === 'blur') {
    if (name === 'focus') focusEditor(editor);
    else blurEditor(editor);
    return true;
  }
  if (name === 'undo') return (historyOf(editor)?.undo(), true);
  if (name === 'redo') return (historyOf(editor)?.redo(), true);
  if (name === 'setValue') {
    const next = isRecord(args) ? args.value : args;
    if (!Array.isArray(next)) {
      throw new Error('setValue requires a Value array');
    }
    editor.update((tx) => {
      rootsReplace(tx, undefined, next as readonly NodeJSON[]);
    });
    return true;
  }
  const markPlugin = MARK_PLUGINS.get(name);
  if (markPlugin) {
    if (!hasPlugin(editor, markPlugin)) {
      throw new Error(`Plugin "${name}" is not installed`);
    }
    toggleBasicMark(editor, name);
    return true;
  }
  if (name === 'paragraph') {
    editor.update((tx) => {
      for (const blk of blocksIn(tx)) {
        setProps(tx, blk.key, { level: null, type: 'paragraph' });
      }
      if (hasPlugin(editor, ListPlugin)) {
        listClear(tx);
      }
    });
    return true;
  }
  const headingMatch = HEADING_COMMAND_RE.exec(name);
  const headingRaw =
    name === 'heading'
      ? isRecord(args)
        ? args.level
        : args
      : headingMatch
        ? Number(headingMatch[1])
        : null;
  if (HEADING_LEVELS.includes(headingRaw as (typeof HEADING_LEVELS)[number])) {
    if (!hasPlugin(editor, HeadingPlugin)) {
      throw new Error('Heading plugin is not installed');
    }
    headingToggle(editor, {
      level: headingRaw as (typeof HEADING_LEVELS)[number],
    });
    return true;
  }
  if (name === 'blockquote') {
    if (!hasPlugin(editor, BlockquotePlugin)) {
      throw new Error('Blockquote plugin is not installed');
    }
    blockquoteToggle(editor);
    return true;
  }
  const listType = LIST_COMMANDS.get(name);
  if (listType) {
    if (!hasPlugin(editor, ListPlugin)) {
      throw new Error('List plugin is not installed');
    }
    listToggle(editor, { type: listType });
    return true;
  }
  return false;
};

export function attachEditorMobileBridge(
  editor: Editor,
  options: AttachEditorMobileBridgeOptions = {}
): MobileBridgeHandle {
  const coalesceMs = options.stateCoalesceMs ?? 10;
  const webkitHandlerName = options.webkitHandlerName ?? 'editorBridge';
  let disposed = false;
  let suppressChange = false;
  let stateTimer: ReturnType<typeof setTimeout> | null = null;
  let lastState = editor.state;
  let lastChildren = valueOf(editor).children;
  let lastStateJson = '';
  let insetTargetApplied: HTMLElement | null = null;

  const post = (message: MobileEditorToHostMessage) => {
    if (disposed) return;
    (
      options.transport ?? resolveNativeTransport(webkitHandlerName)
    )?.postMessage(JSON.stringify(message));
  };

  const flushState = () => {
    if (stateTimer !== null) {
      clearTimeout(stateTimer);
      stateTimer = null;
    }
    const snapshot: MobileEditorToHostMessage = {
      ...readMobileEditorState(editor, options.readActive),
      type: 'state',
    };
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastStateJson) return;
    lastStateJson = serialized;
    post(snapshot);
  };

  const scheduleState = () => {
    if (!disposed && stateTimer === null) {
      stateTimer = setTimeout(flushState, coalesceMs);
    }
  };

  const handleCommand = async (id: string, name: string, args: unknown) => {
    if (name !== 'focus' && name !== 'blur' && editor.readOnly) {
      post({ error: 'Editor is read-only', id, ok: false, type: 'result' });
      return;
    }
    try {
      const custom =
        options.commands && Object.hasOwn(options.commands, name)
          ? options.commands[name]
          : undefined;
      if (custom) await custom(editor, args);
      else if (!runBuiltinCommand(editor, name, args)) {
        throw new Error(`Unknown command "${name}"`);
      }
      post({ id, ok: true, type: 'result' });
      flushState();
    } catch (error) {
      post({
        error: error instanceof Error ? error.message : String(error),
        id,
        ok: false,
        type: 'result',
      });
    }
  };

  const receive = (raw: unknown) => {
    if (disposed) return;
    const message = parseMobileHostMessage(raw);
    if (!message) return;
    if (message.type === 'init') {
      suppressChange = true;
      try {
        editor.update(
          (tx) => {
            rootsReplace(tx, undefined, message.value);
          },
          { save: false }
        );
      } finally {
        suppressChange = false;
      }
      if (message.readOnly !== undefined) {
        editor.readOnly = message.readOnly;
        options.onReadOnlyChange?.(message.readOnly);
      }
      options.onAuthToken?.(message.authToken);
      lastStateJson = '';
      flushState();
      return;
    }
    if (message.type === 'setInset') {
      const target =
        options.insetTarget ??
        (typeof document === 'undefined' ? null : document.documentElement);
      target?.style.setProperty(
        '--editor-mobile-inset-bottom',
        `${message.bottom}px`
      );
      insetTargetApplied = target;
      options.onInsetChange?.(message.bottom);
      return;
    }
    void handleCommand(message.id, message.name, message.args);
  };

  const unsubscribeCommit = editor.subscribe((commit) => {
    const next = editor.state;
    if (lastState !== next && hasEdits(commit)) {
      lastChildren = syncRootChildren(lastChildren, lastState, next);
      lastState = next;
      if (!suppressChange) {
        const remote = commit.change.tags.includes('sync:remote');
        post({
          ...(!remote
            ? {
                change: {
                  steps: commit.change.steps,
                  version: 4,
                },
              }
            : {}),
          ...(remote ? { remote: true } : {}),
          type: 'change',
          value: lastChildren,
        });
      }
    }
    scheduleState();
  });

  const bridgeRef = { receive };
  if (typeof window !== 'undefined') {
    (window as WebViewBridgeWindow).__editorMobileBridge = bridgeRef;
  }

  // Microtask dispatch avoids duplicate `ready` frames in React StrictMode double-mounts
  // and ensures synchronous callers bind the returned handle before `init` arrives.
  queueMicrotask(() => post({ type: 'ready' }));

  return {
    dispose: () => {
      disposed = true;
      if (stateTimer !== null) clearTimeout(stateTimer);
      unsubscribeCommit();
      if (typeof window !== 'undefined') {
        const hostWindow = window as WebViewBridgeWindow;
        if (hostWindow.__editorMobileBridge === bridgeRef) {
          hostWindow.__editorMobileBridge = undefined;
        }
      }
      insetTargetApplied?.style.removeProperty('--editor-mobile-inset-bottom');
      insetTargetApplied = null;
    },
    flushState,
    receive,
  };
}

export function createMobileBridgeHostController(
  options: MobileBridgeHostOptions
) {
  let ready = false;
  let nextId = 1;
  let lastContent: readonly NodeJSON[] = structuredClone(options.initialValue);
  let readOnly = options.readOnly ?? false;
  let { authToken } = options;
  let insetBottom = options.initialInsetBottom ?? 0;
  let lastState: MobileEditorStateSnapshot | null = null;
  const pending = new Map<
    string,
    { reject: (reason: Error) => void; resolve: () => void }
  >();

  const sendInit = () => {
    options.send({
      authToken,
      readOnly,
      type: 'init',
      value: structuredClone(lastContent),
    });
    if (insetBottom > 0) {
      options.send({ bottom: insetBottom, type: 'setInset' });
    }
  };

  return {
    getLastContent: (): readonly NodeJSON[] => structuredClone(lastContent),
    getState: (): MobileEditorStateSnapshot | null => lastState,
    handleWebViewMessage: (raw: unknown): MobileEditorToHostMessage | null => {
      const message = parseMobileEditorMessage(raw);
      if (!message) return null;
      if (message.type === 'ready') {
        ready = true;
        sendInit();
        options.onReady?.();
        return message;
      }
      if (message.type === 'change') {
        lastContent = structuredClone(message.value);
        options.onChange?.(lastContent, {
          ...(message.change ? { change: message.change } : {}),
          ...(message.remote ? { remote: true } : {}),
        });
        return message;
      }
      if (message.type === 'state') {
        const { type: _type, ...snapshot } = message;
        lastState = snapshot;
        options.onState?.(snapshot);
        return message;
      }
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        if (message.ok) waiter.resolve();
        else waiter.reject(new Error(message.error ?? 'Bridge command failed'));
      }
      return message;
    },
    handleWebViewTerminate: () => {
      ready = false;
      for (const entry of pending.values()) {
        entry.reject(new Error('WebView reloaded'));
      }
      pending.clear();
    },
    isReady: () => ready,
    sendCommand: (name: string, args?: unknown): Promise<void> => {
      if (!ready) return Promise.reject(new Error('Bridge is not ready'));
      const id = `cmd-${nextId}`;
      nextId += 1;
      return new Promise<void>((resolve, reject) => {
        pending.set(id, { reject, resolve });
        options.send({ args, id, name, type: 'command' });
      });
    },
    setAuthToken: (nextToken: string | undefined) => {
      authToken = nextToken;
      if (ready) sendInit();
    },
    setInset: (bottom: number) => {
      insetBottom = Math.max(0, Number.isFinite(bottom) ? bottom : 0);
      if (ready) options.send({ bottom: insetBottom, type: 'setInset' });
    },
    setReadOnly: (nextReadOnly: boolean) => {
      readOnly = nextReadOnly;
      if (ready) sendInit();
    },
  };
}
