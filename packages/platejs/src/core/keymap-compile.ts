import type { CompiledShortcutEntry, PluginShortcutBinding } from './facets';
import {
  asString,
  failType,
  getOrInit,
  isFunction,
  isString,
  parsePairs,
} from './plugin-utils';
import { isPlainRecord } from './step-validate';

/** Shortcut contribution entry collected by `keymapFacet`. */
export interface KeymapEntry {
  readonly pluginKey: string;
  readonly shortcuts: Readonly<Record<string, PluginShortcutBinding>>;
}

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
  const fail = (msg: string) => failType(`Plugin "${pluginKey}" ${msg}`);
  if (!isString(combo) || !combo.length) fail('empty shortcut');
  const parts =
    combo === '+'
      ? ['+']
      : combo.endsWith('++')
        ? [...combo.slice(0, -2).split('+'), '+']
        : combo.split('+');
  const rawKey = parts.pop() ?? '';
  const low = rawKey === ' ' ? rawKey : rawKey.trim().toLowerCase();
  const mods = new Set<string>();
  for (const raw of parts) {
    const mod = SHORT_MODS[raw.trim().toLowerCase()];
    if (!mod || mods.has(mod)) {
      fail(`${mod ? 'Duplicate' : 'Unknown'} modifier "${raw}" in "${combo}"`);
    }
    mods.add(mod);
  }
  if (!low || SHORT_MODS[low]) fail(`malformed shortcut "${combo}"`);
  return [
    ...MOD_ORDER.filter((m) => mods.has(m)),
    SHORT_KEY_ALIASES[low] ?? low,
  ].join('+');
}

/** Compiles merged, precedence-ordered shortcut entries into a frozen read-only lookup map. */
export function compileKeymap(
  entries: readonly KeymapEntry[]
): ReadonlyMap<string, readonly CompiledShortcutEntry[]> {
  const byPlugin = new Map<string, Record<string, PluginShortcutBinding>>();
  for (const { pluginKey, shortcuts } of entries) {
    if (!isPlainRecord(shortcuts)) continue;
    const dst = getOrInit(
      byPlugin,
      pluginKey,
      (): Record<string, PluginShortcutBinding> => ({})
    );
    for (const [rawKey, raw] of Object.entries(shortcuts)) {
      if (raw === undefined) continue;
      if (raw === null) {
        try {
          delete dst[normalizeShortcutCombo(rawKey, pluginKey)];
        } catch {
          // Raw key may be a named alias.
        }
        dst[rawKey] = null;
        continue;
      }
      const isFn = isFunction(raw);
      const b = isFn ? { handler: raw } : raw;
      const label = `"${pluginKey}.${rawKey}"`;
      if (!isPlainRecord(b)) failType(`Invalid shortcut ${label}`);
      for (const k of Object.keys(b)) {
        if (!VALID_SPEC.test(k)) {
          failType(`Unknown shortcut key "${k}" on ${label}`);
        }
      }
      if ('readOnly' in b && typeof b.readOnly !== 'boolean') {
        failType(`Invalid readOnly on ${label}`);
      }
      const prev = Object.hasOwn(dst, rawKey) ? dst[rawKey] : undefined;
      const named =
        !isFn && isPlainRecord(prev) && 'keys' in prev ? prev : undefined;
      if (!isFn && ('keys' in b || named)) {
        if (
          b.readOnly === true &&
          named &&
          named.readOnly !== true &&
          !isFunction(b.handler)
        ) {
          failType(
            `Shortcut ${label} cannot set \`readOnly: true\` on an update command.`
          );
        }
        if (b.keys === null) delete dst[rawKey];
        else {
          dst[rawKey] = named
            ? {
                ...named,
                ...(isFunction(b.handler) &&
                  !('readOnly' in b) && { readOnly: undefined }),
                ...b,
              }
            : { ...b };
        }
      } else dst[normalizeShortcutCombo(rawKey, pluginKey)] = b;
    }
  }
  const out = new Map<string, CompiledShortcutEntry[]>();
  for (const [pluginKey, map] of byPlugin) {
    for (const [rawKey, b] of Object.entries(map)) {
      if (
        !b ||
        isFunction(b) ||
        ('keys' in b && !b.keys) ||
        !isFunction(b.handler)
      ) {
        continue;
      }
      const list = Array.isArray(b.keys)
        ? b.keys
        : [asString(b.keys) ?? rawKey];
      for (const k of list) {
        if (!isString(k)) continue;
        getOrInit(out, normalizeShortcutCombo(k, pluginKey), () => []).push(
          Object.freeze({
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
    if (list.length > 1) {
      list.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    }
    Object.freeze(list);
  }
  const ro: Record<PropertyKey, unknown> = { size: out.size };
  for (const m of [
    Symbol.iterator,
    ...'entries forEach get has keys values'.split(' '),
  ]) {
    ro[m] = (out as unknown as Record<PropertyKey, (...a: any[]) => any>)[
      m
    ].bind(out);
  }
  return Object.freeze(ro) as unknown as ReadonlyMap<
    string,
    readonly CompiledShortcutEntry[]
  >;
}
