import { getEditableElement } from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import {
  getInternalEditorRuntimeOwner,
  readShownPreview,
} from './vnextCompat.internal';
import type { Editor } from './vnextCompat.internal';

export type InkLayerHost = Readonly<{
  editable: HTMLElement | null;
  layer: HTMLElement | null;
  view?: Editor | null;
}>;

const INK_LAYER_HOSTS = new WeakMap<object, InkLayerHost[]>();

const ownerKeyOf = (editor: Editor): object =>
  getInternalEditorRuntimeOwner(editor) ?? editor;

const isEditableHost = (
  host: InkLayerHost,
  fallbackEditor: Editor
): boolean => {
  const target = host.view ?? fallbackEditor;

  return !target.state.readOnly && readShownPreview(target) === undefined;
};

const pickConnectedHost = (
  key: object,
  editor: Editor,
  preferExactView: boolean
): InkLayerHost | null => {
  const stack = INK_LAYER_HOSTS.get(key);

  if (!stack || stack.length === 0) return null;

  let writeIndex = 0;

  for (const entry of stack) {
    if (entry.layer?.isConnected) {
      stack[writeIndex] = entry;
      writeIndex += 1;
    }
  }
  stack.length = writeIndex;

  if (stack.length === 0) {
    INK_LAYER_HOSTS.delete(key);

    return null;
  }

  if (preferExactView) {
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      if (stack[index].view === editor) return stack[index];
    }
  }

  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (isEditableHost(stack[index], editor)) return stack[index];
  }

  return stack.at(-1) ?? null;
};

/**
 * Synchronously register or clear the mounted ink layer and editable host for
 * `view` (and its model owner fallback) so `measureAnchor` and `addAnchoredMark`
 * work immediately on mount without waiting for an effect commit.
 */
export const registerInkLayerHost = (
  view: Editor,
  modelEditor: Editor,
  host: InkLayerHost | null,
  expectedLayer?: HTMLElement | null
): void => {
  const keys = new Set<object>([
    view,
    modelEditor,
    ownerKeyOf(view),
    ownerKeyOf(modelEditor),
    ...(EDITOR_INTERNALS.get(view)?.getViewScopeChain?.() ?? []),
  ]);

  if (host) {
    for (const key of keys) {
      const stack = INK_LAYER_HOSTS.get(key) ?? [];
      const existingIndex = stack.findIndex(
        (entry) => entry.layer === host.layer
      );

      if (existingIndex !== -1) {
        stack[existingIndex] = host;
      } else {
        stack.push(host);
      }
      INK_LAYER_HOSTS.set(key, stack);
    }

    return;
  }

  for (const key of keys) {
    const stack = INK_LAYER_HOSTS.get(key);

    if (!stack) continue;

    const kept = stack.filter(
      (entry) => expectedLayer !== undefined && entry.layer !== expectedLayer
    );

    if (kept.length === 0) {
      INK_LAYER_HOSTS.delete(key);
    } else if (kept.length !== stack.length) {
      INK_LAYER_HOSTS.set(key, kept);
    }
  }
};

export const resolveInkHost = (editor: Editor): InkLayerHost => {
  const ownerKey = ownerKeyOf(editor);
  const registered =
    pickConnectedHost(
      EDITOR_INTERNALS.get(editor)?.getViewScopeChain?.().at(-1) ?? editor,
      editor,
      true
    ) ??
    (editor === ownerKey ? pickConnectedHost(ownerKey, editor, false) : null);

  if (registered?.layer?.isConnected) {
    return {
      editable: registered.editable?.isConnected
        ? registered.editable
        : getEditableElement(registered.view ?? editor),
      layer: registered.layer,
      view: registered.view ?? editor,
    };
  }

  const editable = getEditableElement(editor);

  return {
    editable: editable?.isConnected ? editable : null,
    layer: null,
    view: editor,
  };
};
