import type { Editor, PluginShortcutHandler } from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { asObject } from '../../core/plugin-utils';
import { usesAppleDOMHotkeys } from '../platform';
import { historyKey } from './android';

function blocksEdits(editor: Editor) {
  const view = EDITOR_INTERNALS.get(editor);
  return (
    editor.read.readOnly() ||
    !!view?.getActiveProjectionMode?.() ||
    view?.getViewScopeChain?.().some(({ lens }) => {
      const blocks = asObject(lens?.definition)?.blocks;
      return asObject(blocks)?.readOnly === true;
    })
  );
}

export function runShortcut(
  editor: Editor,
  editable: HTMLElement,
  event: KeyboardEvent,
  readOnly: boolean
) {
  const { shortcuts, pluginsByKey } = editor.kit;
  const runtime = editor._runtimeShortcuts;
  if (!shortcuts.size && !runtime?.size) return false;
  const { altKey, ctrlKey, metaKey, shiftKey } = event;
  const extra = (altKey ? 'Alt+' : '') + (shiftKey ? 'Shift+' : '');
  const heads = [(metaKey ? 'Meta+' : '') + (ctrlKey ? 'Ctrl+' : '')];
  if (ctrlKey !== metaKey) {
    if (usesAppleDOMHotkeys(editable.ownerDocument) ? metaKey : ctrlKey) {
      heads.unshift('Mod+');
    } else heads.push('Mod+');
  }
  const code = event.code?.toLowerCase();
  const keys = new Set([event.key?.toLowerCase(), code]);
  if (event.key === ' ') keys.add('space');
  if (code?.length === 4 && code.startsWith('key')) keys.add(code.slice(3));
  let seen: Set<PluginShortcutHandler> | undefined;
  for (const head of heads) {
    for (const key of keys) {
      if (!key) continue;
      const combo = head + extra + key;
      for (const map of [shortcuts, runtime]) {
        const bindings = map?.get(combo);
        if (!bindings) continue;
        for (const { handler, pluginKey, readOnly: viewer } of bindings) {
          // The controller replays history after React, on keyup for Android.
          if (
            (pluginKey === 'history' && historyKey(event) !== undefined) ||
            seen?.has(handler) ||
            (!viewer && (readOnly || blocksEdits(editor)))
          ) {
            continue;
          }
          const plugin = pluginsByKey.get(pluginKey);
          if (!plugin) continue;
          const { options, state } = editor.use(plugin.handle);
          const context = { editor, event, options, state };
          if (handler(context) !== false) return true;
          (seen ??= new Set()).add(handler);
        }
      }
    }
  }
  return false;
}
