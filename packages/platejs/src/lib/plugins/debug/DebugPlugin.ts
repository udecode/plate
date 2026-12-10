import { markLazyApiSafePlugin } from '../../../internal/utils/mergePlugins';
import { definePlugin } from '../../plugin/definePlugin';
import type { DefinitionOf } from '../../plugin/PluginDefinition';

export type DebugErrorType = 'DEFAULT' | 'INVALID_PLUGIN' | (string & {});

export type LogLevel = 'error' | 'info' | 'log' | 'warn';

type LogFunction = (
  message: string,
  type?: DebugErrorType,
  details?: unknown
) => void;

export type DebugApi = {
  error: (message: unknown, type?: DebugErrorType, details?: unknown) => void;
  info: LogFunction;
  log: LogFunction;
  warn: LogFunction;
};

export type DebugPluginState = {
  logger: Partial<Record<LogLevel, LogFunction>>;
  logLevel: LogLevel;
  throwErrors: boolean;
};

const initialState: DebugPluginState = {
  logger: {
    error: (message, type, details) => {
      console.error(`${type ? `[${type}] ` : ''}${message}`, details);
    },
    info: (message, type, details) => {
      console.info(`${type ? `[${type}] ` : ''}${message}`, details);
    },
    log: (message, type, details) => {
      console.log(`${type ? `[${type}] ` : ''}${message}`, details);
    },
    warn: (message, type, details) => {
      console.warn(`${type ? `[${type}] ` : ''}${message}`, details);
    },
  },
  logLevel: 'error',
  throwErrors: true,
};

export class EditorError extends Error {
  type: DebugErrorType;

  constructor(message: string, type: DebugErrorType = 'DEFAULT') {
    super(`[${type}] ${message}`);
    this.name = 'EditorError';
    this.type = type;
  }
}

export const DebugPlugin = markLazyApiSafePlugin(
  definePlugin('debug', {
    api: ({ store }) => {
      const logLevels: LogLevel[] = ['error', 'warn', 'info', 'log'];

      const log = (
        level: LogLevel,
        message: string,
        type?: DebugErrorType,
        details?: unknown
      ) => {
        const state = store.get();

        if (logLevels.indexOf(level) <= logLevels.indexOf(state.logLevel)) {
          if (level === 'error' && state.throwErrors) {
            throw new EditorError(message, type);
          }
          state.logger[level]?.(message, type, details);
        }
      };

      return {
        error: (message: unknown, type?: DebugErrorType, details?: unknown) => {
          log('error', String(message), type, details);
        },
        info: (message: string, type?: DebugErrorType, details?: unknown) => {
          log('info', message, type, details);
        },
        log: (message: string, type?: DebugErrorType, details?: unknown) => {
          log('log', message, type, details);
        },
        warn: (message: string, type?: DebugErrorType, details?: unknown) => {
          log('warn', message, type, details);
        },
      };
    },
    initialState,
  })
);

export type DebugDefinition = DefinitionOf<typeof DebugPlugin>;
