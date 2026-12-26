import type { Editor } from './editor-types';
import type { PortToken } from './ports';

export const VIEW_LOCAL_PORTS =
  /*#__PURE__*/
  new WeakMap<Editor, Map<PortToken<any>, unknown>>();
export const VIEW_REVIVERS =
  /*#__PURE__*/
  new WeakMap<Editor, () => boolean>();
export const SCOPE_VIEW_FACTORY =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.scopeViewFactory');

/** Reconnects a view before its mounted DOM subscribes again. */
export function reviveEditorView(editor: Editor): boolean {
  return VIEW_REVIVERS.get(editor)?.() ?? false;
}

/** Registers a view-scoped port implementation (e.g., per-view DOMHostPort). */
export function setViewLocalPort<T>(
  editor: Editor,
  token: PortToken<T>,
  impl: T
): void {
  let ports = VIEW_LOCAL_PORTS.get(editor);
  if (!ports) {
    ports = new Map<PortToken<any>, unknown>();
    VIEW_LOCAL_PORTS.set(editor, ports);
  }
  ports.set(token, impl);
}

/** Unregisters a view-scoped port implementation if it still matches `impl` (or unconditionally if omitted). */
export function clearViewLocalPort<T>(
  editor: Editor,
  token: PortToken<T>,
  impl?: T
): void {
  const ports = VIEW_LOCAL_PORTS.get(editor);
  if (!ports) return;
  if (impl === undefined || ports.get(token) === impl) {
    ports.delete(token);
  }
  if (ports.size === 0) {
    VIEW_LOCAL_PORTS.delete(editor);
  }
}
