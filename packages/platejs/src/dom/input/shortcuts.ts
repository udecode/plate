import type {
  CompiledShortcutEntry,
  Editor,
  PluginShortcutHandler,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { FACET_RUNNER } from '../../core/facet';
import {
  getFacetByName,
  getFacetEntryByName,
  STORE_RESET_HOOK,
} from '../../core/plugin-core';
import { asObject } from '../../core/plugin-utils';
import { eventHotkeyKeys, isAltGraphEvent } from '../hotkey-match.internal';
import { usesAppleDOMHotkeys } from '../platform';
import { historyKey } from './android';

export function runShortcut(
  editor: Editor,
  editable: HTMLElement,
  event: KeyboardEvent,
  readOnly: boolean
) {
  const shortcuts = getFacetByName<
    ReadonlyMap<string, readonly CompiledShortcutEntry[]>
  >(editor.state.plugins, 'platejs:keymap');
  if (!shortcuts?.size || isAltGraphEvent(event)) return false;
  const { altKey, ctrlKey, metaKey, shiftKey } = event;
  const apple = usesAppleDOMHotkeys(editable.ownerDocument);
  const extra = (altKey ? 'Alt+' : '') + (shiftKey ? 'Shift+' : '');
  const heads = [
    ...(apple && metaKey
      ? [`Mod+${ctrlKey ? 'Ctrl+' : ''}`]
      : !apple && ctrlKey
        ? [`Mod+${metaKey ? 'Meta+' : ''}`]
        : []),
    (metaKey ? 'Meta+' : '') + (ctrlKey ? 'Ctrl+' : ''),
  ];
  let blocked: boolean | undefined;
  let seen: Set<PluginShortcutHandler> | undefined;
  for (const key of eventHotkeyKeys(event, apple)) {
    for (const head of heads) {
      const bindings = shortcuts.get(head + extra + key);
      if (!bindings) continue;
      for (const { handler, pluginKey, readOnly: viewer } of bindings) {
        if (
          (pluginKey === 'history' && historyKey(event) !== undefined) ||
          seen?.has(handler)
        ) {
          continue;
        }
        if (!viewer) {
          if (blocked === undefined) {
            const view = EDITOR_INTERNALS.get(editor);
            blocked =
              readOnly ||
              editor.state.readOnly ||
              !!view?.getActiveProjectionMode?.() ||
              Boolean(
                view
                  ?.getViewScopeChain?.()
                  .some(
                    ({ lens }) =>
                      asObject(asObject(lens?.definition)?.blocks)?.readOnly ===
                      true
                  )
              );
          }
          if (blocked) continue;
        }
        const psTok = getFacetEntryByName(
          editor.state.plugins,
          'platejs:pluginStore'
        );
        const stores =
          (
            psTok as unknown as
              | Record<
                  symbol,
                  | readonly [
                      (e: Editor, k: string) => any,
                      (e: Editor, k: string) => any,
                    ]
                  | undefined
                >
              | undefined
          )?.[FACET_RUNNER] ?? STORE_RESET_HOOK.get;
        const store = stores?.[0](editor, pluginKey);
        if (
          handler({
            editor,
            event,
            options: editor.state.plugins.pluginOptions.get(pluginKey),
            ...(store && {
              state: store,
              store,
              viewStore: stores?.[1](editor, pluginKey),
            }),
          }) !== false
        ) {
          return true;
        }
        (seen ??= new Set()).add(handler);
      }
    }
  }
  return false;
}
