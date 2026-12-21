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

declare const process:
  | { readonly env?: Readonly<Record<string, string | undefined>> }
  | undefined;

/** Headless plugin exposing debug inspection helpers and the active value scrubber. */
export const DebugPlugin =
  /*#__PURE__*/
  definePlugin({
    initialState: () => ({
      logger: {} as Partial<
        Record<
          'error' | 'info' | 'log' | 'warn',
          (message: string, type: string, detail?: unknown) => void
        >
      >,
      logLevel:
        typeof process === 'object' && process?.env?.NODE_ENV === 'production'
          ? 'error'
          : 'warn',
      throwErrors: true,
    }),
    api: ({ store }) => {
      const levels = ['error', 'warn', 'info', 'log'] as const;
      const write =
        (level: (typeof levels)[number]) =>
        (message: string, type = 'DEBUG', detail?: unknown) => {
          const formatted = `[${type}] ${message}`;
          if (level === 'error' && store.get('throwErrors')) {
            throw new EditorError(type, formatted, detail);
          }
          if (
            levels.indexOf(level) >
            (levels as readonly string[]).indexOf(store.get('logLevel'))
          ) {
            return;
          }
          const logger = store.get('logger')?.[level];
          if (logger) logger(message, type, detail);
          else console[level](formatted, detail);
        };
      return {
        error: write('error'),
        getScrubber: () => debugValueScrubber,
        info: write('info'),
        log: write('log'),
        warn: write('warn'),
      };
    },
    key: 'debug',
  });
