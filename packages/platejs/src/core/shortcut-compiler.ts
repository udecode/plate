import { isFunction } from './plugin-utils';
import type {
  AnyPluginHandle,
  mergeShortcutsMaps,
  PluginShortcutHandler,
} from './plugins';

type ShortcutVisitor = (
  shortcuts: unknown,
  pluginKey: string,
  visit: (key: string, binding: Record<string, unknown>, combo: string) => void
) => void;

export const shortcutCompiler = Symbol.for('platejs.shortcutCompiler');

export interface ShortcutCompiler {
  readonly merge: typeof mergeShortcutsMaps;
  readonly visit: ShortcutVisitor;
}

export function compilerOf(handle: AnyPluginHandle) {
  return (handle as { readonly [shortcutCompiler]?: ShortcutCompiler })[
    shortcutCompiler
  ];
}

export function pluginShortcutsFor(
  handle: AnyPluginHandle,
  base: Readonly<Record<string, unknown>> | undefined,
  override: Readonly<Record<string, unknown>> | undefined
) {
  return compilerOf(handle)?.merge(base, override, handle.key);
}

export function shortcutEntries<TOptions, TState extends object>(
  visitShortcuts: ShortcutVisitor | undefined,
  shortcuts: Readonly<Record<string, unknown>> | undefined,
  pluginKey: string
) {
  const entries: Array<{
    readonly combo: string;
    readonly handler: PluginShortcutHandler<TOptions, TState>;
    readonly priority: number;
    readonly readOnly: boolean;
  }> = [];
  visitShortcuts?.(shortcuts, pluginKey, (rawKey, binding, combo) => {
    const handler: PluginShortcutHandler<TOptions, TState> = isFunction(
      binding.handler
    )
      ? (binding.handler as PluginShortcutHandler<TOptions, TState>)
      : (ctx) => {
          const inst = ctx.editor.plugin({ key: pluginKey });
          const api = (inst.api as Record<string, unknown>)[rawKey];
          const update = inst.update[rawKey] ?? inst.commands[rawKey];
          const cmd =
            binding.target === 'api'
              ? api
              : binding.target === 'update'
                ? update
                : (update ?? api);
          return isFunction(cmd) ? (cmd as () => boolean | void)() : false;
        };
    const { priority, readOnly } = binding;
    entries.push({
      combo,
      handler,
      priority:
        typeof priority === 'number' && Number.isFinite(priority)
          ? priority
          : 0,
      readOnly: readOnly === true,
    });
  });
  return entries;
}
