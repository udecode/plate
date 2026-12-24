import type { Editor } from './editor-types';
import { definePlugin } from './plugin-definition';

/** Structured error carrying a machine-readable code and optional detail payload. */
export class EditorError extends Error {
  readonly type: string;
  readonly code: string;
  readonly detail?: unknown;
  constructor(code: string, message: string, detail?: unknown) {
    super(message);
    this.name = 'EditorError';
    this.type = code;
    this.code = code;
    this.detail = detail;
  }
}

let debugValueScrubber: ((value: unknown) => unknown) | null = null;

/** Sets or clears the global scrubber function applied to debug editor snapshots. */
export function setDebugValueScrubber(
  scrubber: ((value: unknown) => unknown) | null
): void {
  debugValueScrubber = scrubber;
}

/** Returns the active debug value scrubber function, if configured. */
export function debugGetScrubber(
  _editor?: Editor
): ((value: unknown) => unknown) | null {
  return debugValueScrubber;
}

declare const process:
  | { readonly env?: Readonly<Record<string, string | undefined>> }
  | undefined;

type DebugLogLevel = 'error' | 'info' | 'log' | 'warn';
const DEBUG_LEVELS: readonly DebugLogLevel[] = ['error', 'warn', 'info', 'log'];
const defaultLogLevel = (): DebugLogLevel =>
  typeof process === 'object' && process?.env?.NODE_ENV === 'production'
    ? 'error'
    : 'warn';

const writeDebug = (
  level: DebugLogLevel,
  editor: Editor,
  message: string,
  type?: string,
  detail?: unknown
): void => {
  const entry = editor.kit?.pluginsByKey?.get('debug');
  if (entry && entry.handle !== DebugPlugin) {
    const customApi = editor._resolvePlugin('debug', entry.handle).api as
      | Partial<Record<DebugLogLevel, (...args: unknown[]) => void>>
      | undefined;
    const customFn = customApi?.[level];
    if (typeof customFn === 'function') {
      if (detail !== undefined) customFn(message, type, detail);
      else if (type !== undefined) customFn(message, type);
      else customFn(message);
      return;
    }
  }
  const resolvedType = type ?? 'DEBUG';
  const store = editor.plugin(DebugPlugin);
  const s = store.installed ? store.store : undefined;
  const formatted = `[${resolvedType}] ${message}`;
  if (level === 'error' && (s ? s.get('throwErrors') : true)) {
    throw new EditorError(resolvedType, formatted, detail);
  }
  if (
    DEBUG_LEVELS.indexOf(level) >
    DEBUG_LEVELS.indexOf(s ? s.get('logLevel') : defaultLogLevel())
  ) {
    return;
  }
  const logger = s?.get('logger')?.[level];
  if (logger) logger(message, resolvedType, detail);
  else console[level](formatted, detail);
};

/** Logs or throws a debug error on `editor`. */
export const debugError = (
  editor: Editor,
  message: string,
  type?: string,
  detail?: unknown
): void => writeDebug('error', editor, message, type, detail);

/** Logs a debug warning on `editor`. */
export const debugWarn = (
  editor: Editor,
  message: string,
  type?: string,
  detail?: unknown
): void => writeDebug('warn', editor, message, type, detail);

/** Logs a debug info message on `editor`. */
export const debugInfo = (
  editor: Editor,
  message: string,
  type?: string,
  detail?: unknown
): void => writeDebug('info', editor, message, type, detail);

/** Logs a verbose debug message on `editor`. */
export const debugLog = (
  editor: Editor,
  message: string,
  type?: string,
  detail?: unknown
): void => writeDebug('log', editor, message, type, detail);

/** Headless plugin exposing debug inspection helpers and the active value scrubber. */
export const DebugPlugin =
  /*#__PURE__*/
  definePlugin({
    initialState: () => ({
      logger: {} as Partial<
        Record<
          DebugLogLevel,
          (message: string, type: string, detail?: unknown) => void
        >
      >,
      logLevel: defaultLogLevel(),
      throwErrors: true,
    }),
    api: ({ editor }) => ({
      error: debugError.bind(null, editor),
      getScrubber: () => debugValueScrubber,
      info: debugInfo.bind(null, editor),
      log: debugLog.bind(null, editor),
      warn: debugWarn.bind(null, editor),
    }),
    key: 'debug',
  });
