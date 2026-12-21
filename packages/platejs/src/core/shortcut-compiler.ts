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
  const compiler = compilerOf(handle);
  if (compiler) return compiler.merge(base, override, handle.key);
  if (!base && !override) return undefined;
  return { ...base, ...override };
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
  const push = (
    rawKey: string,
    binding: Record<string, unknown>,
    combo: string
  ) => {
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
  };
  if (visitShortcuts) {
    visitShortcuts(shortcuts, pluginKey, push);
  } else if (shortcuts) {
    for (const [k, b] of Object.entries(shortcuts)) {
      if (isFunction(b)) push(k, { handler: b }, k);
      else if (b && typeof b === 'object') {
        const s = b as Record<string, unknown>;
        for (const c of Array.isArray(s.keys) ? s.keys : [s.keys ?? k]) {
          if (typeof c === 'string') push(k, s, c);
        }
      }
    }
  }
  return entries;
}
