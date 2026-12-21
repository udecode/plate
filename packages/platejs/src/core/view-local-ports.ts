import type { Editor } from './editor-types';
import type { PortToken } from './ports';

export const VIEW_LOCAL_PORTS =
  /*#__PURE__*/
  new WeakMap<Editor, Map<PortToken<any>, unknown>>();
export const EDITOR_VIEW_PROXY_TARGET =
  /*#__PURE__*/
  new WeakMap<Editor, Editor>();
export const VIEW_REVIVERS =
  /*#__PURE__*/
  new WeakMap<Editor, () => boolean>();

/** Reconnects a view before its mounted DOM subscribes again. */
export function reviveEditorView(editor: Editor): boolean {
  return VIEW_REVIVERS.get(unwrapViewProxyTarget(editor))?.() ?? false;
}

export function unwrapViewProxyTarget(editor: Editor): Editor {
  let target = editor;
  while (EDITOR_VIEW_PROXY_TARGET.has(target)) {
    const next = EDITOR_VIEW_PROXY_TARGET.get(target);
    if (!next || next === target) break;
    target = next;
  }
  return target;
}

/** Registers a view-scoped port implementation (e.g., per-view DOMHostPort). */
export function setViewLocalPort<T>(
  editor: Editor,
  token: PortToken<T>,
  impl: T
): void {
  const target = unwrapViewProxyTarget(editor);
  let ports = VIEW_LOCAL_PORTS.get(target);
  if (!ports) {
    ports = new Map<PortToken<any>, unknown>();
    VIEW_LOCAL_PORTS.set(target, ports);
  }
  ports.set(token, impl);
}

/** Unregisters a view-scoped port implementation if it still matches `impl` (or unconditionally if omitted). */
export function clearViewLocalPort<T>(
  editor: Editor,
  token: PortToken<T>,
  impl?: T
): void {
  const target = unwrapViewProxyTarget(editor);
  const ports = VIEW_LOCAL_PORTS.get(target);
  if (!ports) return;
  if (impl === undefined || ports.get(token) === impl) {
    ports.delete(token);
  }
  if (ports.size === 0) {
    VIEW_LOCAL_PORTS.delete(target);
  }
}
