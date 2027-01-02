import { keymapFacet } from './facets';
import type { Shortcut } from './keymap';
import { compiledOf, type Reader } from './reader';
import { schemaFacet } from './schema';

type PluginName = string | Readonly<{ key: string }>;
const keyOf = (plugin: PluginName): string =>
  typeof plugin === 'string' ? plugin : plugin.key;

/** Whether a plugin is on. */
export const hasPlugin = (reader: Reader, plugin: PluginName): boolean =>
  compiledOf(reader).keys.has(keyOf(plugin));

/** The options of a plugin with everything that configured them, or undefined when it is not there. */
export const pluginOptions = <O extends object = Record<string, unknown>>(
  reader: Reader,
  plugin: string | Readonly<{ key: string; defaultOptions?: O }>
): Readonly<O> | undefined =>
  compiledOf(reader).options.get(keyOf(plugin)) as Readonly<O> | undefined;

/** The type of the element that a plugin owns. */
export function pluginElementType(reader: Reader, plugin: PluginName): string {
  const key = keyOf(plugin);
  const { getFacet, options } = compiledOf(reader);
  const { type } = options.get(key) ?? {};
  if (typeof type === 'string') return type;
  const { nodes } = getFacet(schemaFacet);
  if (nodes.has(key)) return key;
  for (const [name, { pluginKey }] of nodes) if (pluginKey === key) return name;
  return key;
}

/** The shortcuts of a plugin with their keys, as for a menu or a help page. */
export function pluginShortcuts(
  reader: Reader,
  plugin: PluginName
): readonly Shortcut[] {
  const key = keyOf(plugin);
  const found = new Set<Shortcut>();
  for (const list of compiledOf(reader).getFacet(keymapFacet).values()) {
    for (const shortcut of list) {
      if (shortcut.pluginKey === key) found.add(shortcut);
    }
  }
  return [...found];
}
