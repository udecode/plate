import {
  type Editor,
  facet,
  getPluginStore,
  getPluginViewStore,
  keymapFacet,
  type PluginShortcutHandler,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { asObject } from '../../core/plugin-utils';
import { eventHotkeyKeys, isAltGraphEvent } from '../hotkey-match.internal';
import { usesAppleDOMHotkeys } from '../platform';
import { historyKey } from './android';

const blocksEdits = (editor: Editor) => {
  const view = EDITOR_INTERNALS.get(editor);
  return (
    editor.state.readOnly ||
    !!view?.getActiveProjectionMode?.() ||
    view
      ?.getViewScopeChain?.()
      .some(
        ({ lens }) =>
          asObject(asObject(lens?.definition)?.blocks)?.readOnly === true
      )
  );
};

export function runShortcut(
  editor: Editor,
  editable: HTMLElement,
  event: KeyboardEvent,
  readOnly: boolean
) {
  const shortcuts = facet(editor, keymapFacet);
  if (!shortcuts.size || isAltGraphEvent(event)) return false;
  const { altKey, ctrlKey, metaKey, shiftKey } = event;
  const apple = usesAppleDOMHotkeys(editable.ownerDocument);
  const extra = (altKey ? 'Alt+' : '') + (shiftKey ? 'Shift+' : '');
  const heads: string[] = [];
  if (apple && metaKey) heads.push(`Mod+${ctrlKey ? 'Ctrl+' : ''}`);
  else if (!apple && ctrlKey) heads.push(`Mod+${metaKey ? 'Meta+' : ''}`);
  heads.push((metaKey ? 'Meta+' : '') + (ctrlKey ? 'Ctrl+' : ''));
  let seen: Set<PluginShortcutHandler> | undefined;
  for (const key of eventHotkeyKeys(event, apple)) {
    for (const head of heads) {
      const bindings = shortcuts.get(head + extra + key);
      if (!bindings) continue;
      for (const { handler, pluginKey, readOnly: viewer } of bindings) {
        if (
          (pluginKey === 'history' && historyKey(event) !== undefined) ||
          seen?.has(handler) ||
          (!viewer && (readOnly || blocksEdits(editor)))
        ) {
          continue;
        }
        const store = getPluginStore(editor, pluginKey);
        if (
          handler({
            editor,
            event,
            options: editor.state.plugins.pluginOptions.get(pluginKey),
            state: store,
            store,
            viewStore: getPluginViewStore(editor, pluginKey),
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
