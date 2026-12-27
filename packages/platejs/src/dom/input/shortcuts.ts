import {
  type CompiledShortcutEntry,
  type Editor,
  facet,
  getPluginStore,
  getPluginViewStore,
  keymapFacet,
  type PluginShortcutHandler,
} from '../../core';
import { isViewEventsReadOnly } from '../../core/commit-pipeline';
import { eventHotkeyKeys, isAltGraphEvent } from '../hotkey-match.internal';
import { usesAppleDOMHotkeys } from '../platform';
import { historyKey } from './android';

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
  const lit = (metaKey ? 'Meta+' : '') + (ctrlKey ? 'Ctrl+' : '');
  const heads =
    apple && metaKey
      ? [`Mod+${ctrlKey ? 'Ctrl+' : ''}`, lit]
      : !apple && ctrlKey
        ? [`Mod+${metaKey ? 'Meta+' : ''}`, lit]
        : [lit];
  const hits: CompiledShortcutEntry[] = [];
  for (const key of eventHotkeyKeys(event, apple)) {
    for (const head of heads) {
      const list = shortcuts.get(head + extra + key);
      if (list) hits.push(...list);
    }
  }
  if (!hits.length) return false;
  hits.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  let blocked: boolean | undefined;
  let seen: Set<PluginShortcutHandler> | undefined;
  for (const { handler, pluginKey, readOnly: viewer } of hits) {
    if (
      (pluginKey === 'history' && historyKey(event) !== undefined) ||
      seen?.has(handler) ||
      (!viewer && (blocked ??= isViewEventsReadOnly(editor, readOnly)))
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
  return false;
}
