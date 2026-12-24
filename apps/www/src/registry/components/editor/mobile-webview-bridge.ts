import {
  BaseBlockquotePlugin,
  BaseBoldPlugin,
  BaseCodePlugin,
  BaseHeadingPlugin,
  BaseHighlightPlugin,
  BaseItalicPlugin,
  BaseListPlugin,
  BaseStrikethroughPlugin,
  BaseUnderlinePlugin,
  type Editor,
  type Point,
  type Range,
  setEditorReadOnly,
  type Value,
  blocksReset,
  blurEditor,
  canRedo,
  canUndo,
  childrenGet,
  focusEditor,
  nodesAbove,
  nodesBlocks,
  redo,
  selectionGet,
  selectionRanges,
  undo,
  valueReplace,
  blockquoteToggle,
  headingLevel,
  headingToggle,
  isBasicMarkActive,
  listClear,
  listIsActive,
  listToggle,
  toggleBasicMark,
} from 'platejs';

export type MobileHostToEditorMessage =
  | { authToken?: string; readOnly?: boolean; type: 'init'; value: Value }
  | { args?: unknown; id: string; name: string; type: 'command' }
  | { bottom: number; type: 'setInset' };

export type MobileEditorStateSnapshot = {
  active: Record<string, boolean>;
  canRedo: boolean;
  canUndo: boolean;
  readOnly: boolean;
  selection: Range | null;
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
      value: Value;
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
  initialValue: Value;
  onChange?: (
    value: Value,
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

const MARK_PLUGINS = {
  bold: BaseBoldPlugin,
  code: BaseCodePlugin,
  highlight: BaseHighlightPlugin,
  italic: BaseItalicPlugin,
  strikethrough: BaseStrikethroughPlugin,
  underline: BaseUnderlinePlugin,
} as const;

const LIST_COMMANDS = {
  bulletedList: 'bulleted',
  numberedList: 'numbered',
  todoList: 'task',
} as const;

const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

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
      value: data.value as Value,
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
  if (
    !isRecord(value) ||
    !Array.isArray(value.path) ||
    !value.path.every((segment) => typeof segment === 'number') ||
    typeof value.offset !== 'number'
  ) {
    return null;
  }

  return { offset: value.offset, path: value.path };
};

const parseRange = (value: unknown): Range | null => {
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
      value: data.value as Value,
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
  const { readOnly } = editor.state;
  const selection = selectionGet(editor);
  const active: Record<string, boolean> = {};

  for (const [name, plugin] of Object.entries(MARK_PLUGINS)) {
    const portal = editor.plugin(plugin);
    active[name] = portal.installed && isBasicMarkActive(editor, name);
  }

  const heading = editor.plugin(BaseHeadingPlugin);
  const lowest = selection ? nodesBlocks(editor, { mode: 'lowest' }) : [];
  const level =
    heading.installed && lowest.length > 0
      ? headingLevel(editor, lowest[0][0])
      : undefined;
  active.h1 = level === 1;
  active.h2 = level === 2;
  active.h3 = level === 3;

  const quote = editor.plugin(BaseBlockquotePlugin);
  const highest =
    quote.installed && selection
      ? nodesBlocks(editor, { mode: 'highest' })
      : [];
  active.blockquote =
    highest.length > 0 &&
    highest.every(
      ([node, path]) =>
        node.type === quote.schema.type ||
        Boolean(nodesAbove(editor, { at: path, type: BaseBlockquotePlugin }))
    );

  const list = editor.plugin(BaseListPlugin);
  for (const [name, listType] of Object.entries(LIST_COMMANDS)) {
    active[name] = list.installed && listIsActive(editor, { type: listType });
  }

  const [range = null] = selectionRanges(editor);

  return {
    active: readActive ? { ...active, ...readActive(editor) } : active,
    canRedo: !readOnly && canRedo(editor),
    canUndo: !readOnly && canUndo(editor),
    readOnly,
    selection: range ? { anchor: range.anchor, focus: range.focus } : null,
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
  if (name === 'undo') return (undo(editor), true);
  if (name === 'redo') return (redo(editor), true);
  if (name === 'setValue') {
    const next = isRecord(args) ? args.value : args;
    if (!Array.isArray(next)) {
      throw new Error('setValue requires a Value array');
    }
    editor.update((tx) => {
      valueReplace(tx, { children: next as Value });
    });
    return true;
  }
  if (name in MARK_PLUGINS) {
    const portal = editor.plugin(
      MARK_PLUGINS[name as keyof typeof MARK_PLUGINS]
    );
    if (!portal.installed) throw new Error(`Plugin "${name}" is not installed`);
    toggleBasicMark(editor, name);
    return true;
  }
  if (name === 'paragraph') {
    editor.update((tx) => {
      blocksReset(tx, { unset: ['level'] });
      if (editor.plugin(BaseListPlugin).installed) {
        listClear(tx);
      }
    });
    return true;
  }
  const headingRaw =
    name === 'heading'
      ? isRecord(args)
        ? args.level
        : args
      : name.startsWith('h')
        ? Number(name.slice(1))
        : null;
  if (HEADING_LEVELS.includes(headingRaw as (typeof HEADING_LEVELS)[number])) {
    const heading = editor.plugin(BaseHeadingPlugin);
    if (!heading.installed) throw new Error('Heading plugin is not installed');
    headingToggle(editor, {
      level: headingRaw as (typeof HEADING_LEVELS)[number],
    });
    return true;
  }
  if (name === 'blockquote') {
    const quote = editor.plugin(BaseBlockquotePlugin);
    if (!quote.installed) throw new Error('Blockquote plugin is not installed');
    blockquoteToggle(editor);
    return true;
  }
  if (name in LIST_COMMANDS) {
    const list = editor.plugin(BaseListPlugin);
    if (!list.installed) throw new Error('List plugin is not installed');
    listToggle(editor, {
      type: LIST_COMMANDS[name as keyof typeof LIST_COMMANDS],
    });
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
  let lastStateJson = '';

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
    if (name !== 'focus' && name !== 'blur' && editor.state.readOnly) {
      post({ error: 'Editor is read-only', id, ok: false, type: 'result' });
      return;
    }
    try {
      const custom = options.commands?.[name];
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
        editor.update((tx) => {
          tx.history.skip();
          valueReplace(tx, { children: message.value });
        });
      } finally {
        suppressChange = false;
      }
      if (message.readOnly !== undefined) {
        setEditorReadOnly(editor, message.readOnly);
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

  const onMessageEvent = (event: Event) =>
    receive((event as MessageEvent).data);
  const unsubscribeCommit = editor.subscribeCommit((commit) => {
    if (!suppressChange && commit.changed.hasAny('document')) {
      const remote = commit.meta?.origin === 'sync:remote';
      const serialized =
        !remote && !commit.changes.empty
          ? parseDocumentChangeJson(commit.changes.toJSON())
          : undefined;
      post({
        ...(serialized ? { change: serialized } : {}),
        ...(remote ? { remote: true } : {}),
        type: 'change',
        value: childrenGet(editor),
      });
    }
    scheduleState();
  });

  const bridgeRef = { receive };
  let insetTargetApplied: HTMLElement | null = null;
  if (typeof window !== 'undefined') {
    (window as WebViewBridgeWindow).__editorMobileBridge = bridgeRef;
    window.addEventListener('message', onMessageEvent);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('message', onMessageEvent);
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
        window.removeEventListener('message', onMessageEvent);
        const hostWindow = window as WebViewBridgeWindow;
        if (hostWindow.__editorMobileBridge === bridgeRef) {
          hostWindow.__editorMobileBridge = undefined;
        }
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('message', onMessageEvent);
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
  let lastContent: Value = structuredClone(options.initialValue);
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
    getLastContent: (): Value => structuredClone(lastContent),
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
