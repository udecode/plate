import type { CompiledShortcutEntry, PluginShortcutBinding } from './facets';
import {
  asString,
  failType,
  getOrInit,
  isFunction,
  isPlainObj,
  isString,
  parsePairs,
} from './plugin-utils';

/** Shortcut contribution entry collected by `keymapFacet`. */
export interface KeymapEntry {
  readonly pluginKey: string;
  readonly shortcuts: Readonly<Record<string, PluginShortcutBinding>>;
}

const { entries: objEntries, freeze, hasOwn, keys: objKeys } = Object;
const VALID_SPEC = /^(?:handler|keys|priority|readOnly)$/;
const MOD_ORDER = ['Mod', 'Meta', 'Ctrl', 'Alt', 'Shift'];
export const SHORT_MODS =
  /*#__PURE__*/
  parsePairs(
    'alt:Alt cmd:Meta command:Meta control:Ctrl ctl:Ctrl ctrl:Ctrl meta:Meta mod:Mod opt:Alt option:Alt shift:Shift win:Meta windows:Meta'
  );
export const SHORT_KEY_ALIASES =
  /*#__PURE__*/
  parsePairs(
    "add:+ backquote:` backslash:\\ bracketleft:[ bracketright:] comma:, del:delete down:arrowdown equal:= esc:escape ins:insert left:arrowleft minus:- period:. plus:+ quote:' return:enter right:arrowright semicolon:; slash:/ spacebar:space up:arrowup"
  );

/** Normalizes a shortcut combo to canonical Mod+Alt+Shift+<key> form. */
export function normalizeShortcutCombo(
  combo: string,
  pluginKey = '<unknown>'
): string {
  const bad = (m: string) => failType(`Plugin "${pluginKey}" ${m}`);
  if (!isString(combo) || !combo) bad('empty shortcut');
  const parts =
    combo === '+'
      ? ['+']
      : combo.endsWith('++')
        ? [...combo.slice(0, -2).split('+'), '+']
        : combo.split('+');
  const raw = parts.pop() ?? '';
  const low = raw === ' ' ? 'space' : raw.trim().toLowerCase();
  const mods = new Set<string>();
  for (const r of parts) {
    const mod = SHORT_MODS[r.trim().toLowerCase()];
    if (!mod || mods.has(mod)) {
      bad(`${mod ? 'Duplicate' : 'Unknown'} modifier "${r}" in "${combo}"`);
    }
    mods.add(mod);
  }
  if (!low || SHORT_MODS[low]) bad(`malformed shortcut "${combo}"`);
  return [
    ...MOD_ORDER.filter((m) => mods.has(m)),
    SHORT_KEY_ALIASES[low] ?? low,
  ].join('+');
}

export function mergeKeymapEntries(
  entries: readonly KeymapEntry[]
): Map<string, Record<string, PluginShortcutBinding>> {
  const byPlugin = new Map<string, Record<string, PluginShortcutBinding>>();
  for (const { pluginKey, shortcuts } of entries) {
    if (!isPlainObj(shortcuts)) continue;
    const dst = getOrInit(
      byPlugin,
      pluginKey,
      (): Record<string, PluginShortcutBinding> => ({})
    );
    for (const [rk, raw] of objEntries(shortcuts)) {
      if (raw === undefined) continue;
      if (raw === null) {
        try {
          delete dst[normalizeShortcutCombo(rk, pluginKey)];
        } catch {
          /* ignore invalid key on null removal */
        }
        dst[rk] = null;
        continue;
      }
      const isFn = isFunction(raw);
      const b = isFn ? { handler: raw } : raw;
      const lbl = `"${pluginKey}.${rk}"`;
      if (!isPlainObj(b)) failType(`Invalid shortcut ${lbl}`);
      for (const k of objKeys(b)) {
        if (!VALID_SPEC.test(k)) {
          failType(`Unknown shortcut key "${k}" on ${lbl}`);
        }
      }
      if ('readOnly' in b && typeof b.readOnly !== 'boolean') {
        failType(`Invalid readOnly on ${lbl}`);
      }
      const prev = hasOwn(dst, rk) ? dst[rk] : undefined;
      const named =
        !isFn && isPlainObj(prev) && 'keys' in prev ? prev : undefined;
      if (!isFn && ('keys' in b || named)) {
        if (
          b.readOnly === true &&
          named &&
          !named.readOnly &&
          !isFunction(b.handler)
        ) {
          failType(
            `Shortcut ${lbl} cannot set \`readOnly: true\` on an update command.`
          );
        }
        if (b.keys === null) delete dst[rk];
        else {
          dst[rk] = named
            ? {
                ...named,
                ...(isFunction(b.handler) &&
                  !('readOnly' in b) && { readOnly: undefined }),
                ...b,
              }
            : { ...b };
        }
      } else dst[normalizeShortcutCombo(rk, pluginKey)] = b;
    }
  }
  return byPlugin;
}

export function compileKeymap(
  entries: readonly KeymapEntry[]
): ReadonlyMap<string, readonly CompiledShortcutEntry[]> {
  const byPlugin = mergeKeymapEntries(entries);
  const out = new Map<string, CompiledShortcutEntry[]>();
  for (const [pluginKey, map] of byPlugin) {
    for (const [rk, b] of objEntries(map)) {
      if (
        !b ||
        isFunction(b) ||
        ('keys' in b && !b.keys) ||
        !isFunction(b.handler)
      ) {
        continue;
      }
      for (const k of Array.isArray(b.keys)
        ? b.keys
        : [asString(b.keys) ?? rk]) {
        if (!isString(k)) continue;
        getOrInit(out, normalizeShortcutCombo(k, pluginKey), () => []).push(
          freeze({
            handler: b.handler,
            pluginKey,
            ...(Number.isFinite(b.priority) &&
              b.priority !== 0 && { priority: b.priority }),
            readOnly: b.readOnly === true,
          })
        );
      }
    }
  }
  for (const list of out.values()) {
    freeze(list.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)));
  }
  const ro: Record<PropertyKey, unknown> = { size: out.size };
  for (const m of [
    Symbol.iterator,
    ...'entries forEach get has keys values'.split(' '),
  ]) {
    ro[m] = (out as any)[m].bind(out);
  }
  return freeze(ro) as unknown as ReadonlyMap<
    string,
    readonly CompiledShortcutEntry[]
  >;
}
