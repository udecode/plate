import { facet, type FacetNode, type Precedence, provide } from './facet';
import { keyFacet, keymapFacet, type ShortcutContext } from './facets';
import type { CompiledPlugins } from './plugin';

/** Returns false when it did nothing, and the next handler gets the key. */
export type ShortcutHandler = (context: ShortcutContext) => boolean | void;
/** Declarative specification for a named keyboard shortcut handler and key bindings. */
export interface ShortcutSpec {
  readonly handler?: ShortcutHandler;
  /**
   * `mod+shift+x`. `mod` is Command on Apple devices and Control elsewhere. A name such as `period` or `bracketleft`
   * is the place of a key on any keyboard. Null takes the keys away.
   */
  readonly keys?: string | readonly string[] | null;
  /** Higher runs first. */
  readonly priority?: number;
  /** True lets it run in an editor that only reads. */
  readonly readOnly?: boolean;
}
/** By name. Null removes one. */
export type Shortcuts = Readonly<
  Record<string, ShortcutHandler | ShortcutSpec | null | undefined>
>;
/** Adds shortcuts to those known by the key of their plugin and their name. `keymap` makes one. */
export type KeymapEntry = (
  named: Map<string, Shortcut | null>,
  options: CompiledPlugins['options']
) => void;
/** Resolved keyboard shortcut entry bound to normalized key combinations. */
export interface Shortcut {
  readonly pluginKey: string;
  readonly name: string;
  readonly keys: readonly string[];
  readonly handler: ShortcutHandler;
  readonly priority: number;
  readonly readOnly: boolean;
}
/** Lookup map from normalized key combination string to ordered shortcut handlers. */
export type Keymap = ReadonlyMap<string, readonly Shortcut[]>;

const MODIFIERS = ['mod', 'meta', 'ctrl', 'alt', 'shift'];
const NAMES: Readonly<Record<string, string>> = {
  add: '+',
  cmd: 'meta',
  command: 'meta',
  control: 'ctrl',
  del: 'delete',
  down: 'arrowdown',
  esc: 'escape',
  left: 'arrowleft',
  opt: 'alt',
  option: 'alt',
  plus: '+',
  return: 'enter',
  right: 'arrowright',
  ' ': 'space',
  up: 'arrowup',
};
/** One spelling for a key combination, as in `mod+shift+z`. */
export function normalizeShortcutCombo(combo: string): string {
  const parts = combo.split(/\+(?!$)/).map((part) => {
    const name =
      part === ' '
        ? part
        : part
            .trim()
            .toLowerCase()
            .replace(/^(?:key|digit)(?=.$)/, '');
    return NAMES[name] ?? name;
  });
  const key = parts.pop();
  if (
    !key ||
    /.\+/.test(key) ||
    MODIFIERS.includes(key) ||
    parts.some((part) => !MODIFIERS.includes(part))
  ) {
    throw new TypeError(`"${combo}" is not a key combination`);
  }
  return [...MODIFIERS.filter((name) => parts.includes(name)), key].join('+');
}

function addTo(
  named: Map<string, Shortcut | null>,
  pluginKey: string,
  shortcuts: Shortcuts
): void {
  for (const [name, value] of Object.entries(shortcuts)) {
    if (value === undefined) continue;
    const id = `${pluginKey}/${name}`;
    const spec: ShortcutSpec | null =
      typeof value === 'function' ? { handler: value } : value;
    const known = named.get(id);
    const handler = spec?.handler ?? known?.handler;
    if (!spec || spec.keys === null || !handler) {
      named.set(id, null);
      continue;
    }
    const keys =
      spec.keys !== undefined
        ? spec.keys
        : 'keys' in spec
          ? (known?.keys ?? [])
          : (known?.keys ?? name);
    named.set(id, {
      pluginKey,
      name,
      handler,
      keys: (typeof keys === 'string' ? [keys] : keys).map(
        normalizeShortcutCombo
      ),
      priority: spec.priority ?? known?.priority ?? 0,
      readOnly: spec.readOnly ?? known?.readOnly ?? false,
    });
  }
}
const runShortcuts: FacetNode =
  /*#__PURE__*/
  provide(keyFacet, ({ editor, event, combos, readOnly }) => {
    const shortcuts = facet(editor, keymapFacet);
    return combos
      .flatMap((name) => shortcuts.get(name) ?? [])
      .some(
        (each) =>
          (each.readOnly || !readOnly) &&
          each.handler({ editor, event }) !== false
      );
  });
/** Adds shortcuts. Name them so that an app can give them other keys, here or in the `shortcuts` of the plugin. */
export const keymap = (
  pluginKey: string,
  shortcuts: Shortcuts,
  options?: Readonly<{ precedence?: Precedence }>
): readonly FacetNode[] => [
  provide(
    keymapFacet,
    (named, all) => {
      addTo(named, pluginKey, shortcuts);
      const own = all.get(pluginKey)?.shortcuts as Shortcuts | undefined;
      if (own) addTo(named, pluginKey, own);
    },
    options
  ),
  runShortcuts,
];
