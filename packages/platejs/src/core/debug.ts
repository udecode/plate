import type { Editor } from './editor-types';
import { provide } from './facet';
import { pluginStoreFacet } from './facets';
import { definePlugin } from './plugin';
import { getPluginStore } from './plugin-stores';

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

/** Severity levels supported by `DebugPlugin` loggers. */
export type DebugLogLevel = 'error' | 'info' | 'log' | 'warn';
/** Runtime state stored by `DebugPlugin`, including active log level and logger sinks. */
export interface DebugPluginState {
  readonly logger: Partial<
    Record<
      DebugLogLevel,
      (message: string, type: string, detail?: unknown) => void
    >
  >;
  readonly logLevel: DebugLogLevel;
  readonly throwErrors: boolean;
}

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
  const resolvedType = type ?? 'DEBUG';
  const s = getPluginStore<DebugPluginState>(editor, DebugPlugin);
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
  definePlugin<Partial<DebugPluginState>>({
    key: 'debug',
    options: {
      logger: undefined,
      logLevel: undefined,
      throwErrors: undefined,
    },
    build: ({ options }) => [
      provide(pluginStoreFacet, {
        initialState: () => ({
          logger: options.logger ?? {},
          logLevel: options.logLevel ?? defaultLogLevel(),
          throwErrors: options.throwErrors ?? true,
        }),
        key: 'debug',
      }),
    ],
  });
