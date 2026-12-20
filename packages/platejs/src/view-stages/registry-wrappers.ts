import type { Editor } from '../core';
import { collectNodeWrapperDescriptors } from '../react/plate-view-shared';

export function subscribeWrappers(
  editor: Editor,
  onCleanup: (fn: () => void) => void,
  flush: () => void
) {
  const wrapDescs = [
    ...(collectNodeWrapperDescriptors(editor, 'wrapNode') ?? []),
    ...(collectNodeWrapperDescriptors(editor, 'wrapNodeChildren') ?? []),
  ];
  if (wrapDescs.length > 0) {
    let isWrapFlushing = false;
    const scheduleWrapFlush = () => {
      if (isWrapFlushing) return;
      isWrapFlushing = true;
      try {
        flush();
      } finally {
        isWrapFlushing = false;
      }
    };
    const seenWrapKeys = new Set<string>();
    for (const desc of wrapDescs) {
      if (seenWrapKeys.has(desc.pluginKey)) continue;
      seenWrapKeys.add(desc.pluginKey);
      const entry = editor.kit.pluginsByKey.get(desc.pluginKey);
      if (!entry) continue;
      onCleanup(editor.use(entry.handle).state.subscribe(scheduleWrapFlush));
      const vs = editor.plugin(entry.handle).viewStore;
      if (typeof vs?.subscribe === 'function') {
        onCleanup(vs.subscribe(scheduleWrapFlush));
      }
    }
  }
}
