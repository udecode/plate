import {
  AuthoredPolicyPort,
  type Commit,
  ContentSlice,
  deselectEditor as coreDeselectEditor,
  type Descendant,
  type Editor as CoreEditor,
  type ElementNode,
  insertClipboardData as coreInsertClipboardData,
  isElementNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  type PortToken,
  readClipboardSlice as coreReadClipboardSlice,
  subscribeEditorViewState as coreSubscribeEditorViewState,
  type Transaction,
  writeClipboardSelection as coreWriteClipboardSelection,
  nodesGet,
  nodesPath,
  valueGet,
} from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import { runHistoryMeta } from '../../../core/queries/editor';
import {
  clearDOMSelection,
  isComposingKeyEvent,
  isHotkey,
  usesAppleDOMHotkeys as isApple,
  writeDOMSelectionPoints,
} from '../../../dom';
import {
  findUniqueShapeHolder,
  getBoardPresentationToken,
  readInstalledBoardNodeType,
} from '../../../features/board/vnextBoardCore.internal';
import { BaseUploadPlugin, uploadAdmit } from '../../../features/upload';
import {
  type BasePluginInput,
  createEditorView,
  type Editor,
  EditorElement,
  type EditorElementProps,
  HistoryPlugin,
  toReactPlugin,
  useComposedRef,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useElementSelected,
  useModelEditor,
  useRootEditor,
} from '../../react';

export {
  ContentSlice,
  createEditorView,
  EditorElement,
  findUniqueShapeHolder,
  HistoryPlugin,
  isComposingKeyEvent,
  toReactPlugin,
  useComposedRef,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useElementSelected,
  useModelEditor,
  useRootEditor,
};

export type {
  BasePluginInput,
  CoreEditor,
  Descendant,
  Editor,
  EditorElementProps,
  ElementNode,
  NodeKey,
  Path,
  Transaction,
};

export type RuntimeEditor = CoreEditor | Editor;
export type EditorHistoryController = ReturnType<typeof useEditorHistory>;
export type ComposingEditorLike = CoreEditor | Editor;

export const UPLOAD_COMMIT_TAG = 'upload';

export const isDOMNode = (value: unknown): value is globalThis.Node =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { readonly nodeType?: unknown }).nodeType === 'number';

export const isDOMElement = (value: unknown): value is globalThis.Element =>
  isDOMNode(value) && value.nodeType === 1;

export const isElementFocused = (
  element: globalThis.Element | null
): boolean => {
  if (!element) return false;
  const root = element.getRootNode();
  const active =
    root && 'activeElement' in root
      ? (root as Document | ShadowRoot).activeElement
      : element.ownerDocument?.activeElement;

  return active === element;
};

export type DOMSelectionSnapshot = Readonly<{
  anchorNode: globalThis.Node;
  anchorOffset: number;
  focusNode: globalThis.Node;
  focusOffset: number;
}>;

const selectionOfTree = (
  tree: Document | ShadowRoot
): globalThis.Selection | null => {
  if ('getSelection' in tree && typeof tree.getSelection === 'function') {
    return tree.getSelection();
  }
  const doc = 'ownerDocument' in tree ? tree.ownerDocument : (tree as Document);

  return doc?.defaultView?.getSelection?.() ?? doc?.getSelection?.() ?? null;
};

export const captureDOMSelection = (
  tree: Document | ShadowRoot
): DOMSelectionSnapshot | null => {
  const sel = selectionOfTree(tree);

  if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode) {
    return null;
  }

  return {
    anchorNode: sel.anchorNode,
    anchorOffset: sel.anchorOffset,
    focusNode: sel.focusNode,
    focusOffset: sel.focusOffset,
  };
};

export const clearEditableDOMSelection = (
  editable: HTMLElement | null,
  options?: Readonly<{
    policy?: string;
    restore?: DOMSelectionSnapshot | null;
  }>
): void => {
  if (!editable) return;
  const root = editable.getRootNode();
  const tree =
    root.nodeType === 9 || root.nodeType === 11
      ? (root as Document | ShadowRoot)
      : editable.ownerDocument;
  const sel = selectionOfTree(tree);

  if (!sel) return;
  if (
    options?.restore &&
    options.restore.anchorNode.isConnected &&
    options.restore.focusNode.isConnected
  ) {
    try {
      writeDOMSelectionPoints(
        sel,
        options.restore.anchorNode,
        options.restore.anchorOffset,
        options.restore.focusNode,
        options.restore.focusOffset
      );

      return;
    } catch {
      // Fall through to clear
    }
  }
  if (
    sel.rangeCount > 0 &&
    sel.anchorNode &&
    editable.contains(sel.anchorNode)
  ) {
    clearDOMSelection(sel);
  }
};

export const writeEditableDOMSelection = (
  editable: HTMLElement,
  range: Readonly<{
    anchor: readonly [globalThis.Node, number];
    focus: readonly [globalThis.Node, number];
  }>,
  _options?: Readonly<{ policy?: string }>
): boolean => {
  const root = editable.getRootNode();
  const tree =
    root.nodeType === 9 || root.nodeType === 11
      ? (root as Document | ShadowRoot)
      : editable.ownerDocument;
  const sel = selectionOfTree(tree);

  if (!sel) return false;
  try {
    writeDOMSelectionPoints(
      sel,
      range.anchor[0],
      range.anchor[1],
      range.focus[0],
      range.focus[1]
    );

    return true;
  } catch {
    return false;
  }
};

export const usesAppleDOMHotkeys = (event: KeyboardEvent) =>
  isApple(event.view ?? event.target);

export const Hotkeys = {
  isRedo: (event: KeyboardEvent) =>
    usesAppleDOMHotkeys(event)
      ? isHotkey('mod+shift+z', event)
      : isHotkey(['mod+shift+z', 'ctrl+y'], event),
  isUndo: (event: KeyboardEvent) => isHotkey('mod+z', event),
};

export const hasEditableTarget = (
  _editor: RuntimeEditor,
  target: EventTarget | null
): target is globalThis.Node => {
  if (!isDOMNode(target)) return false;
  const el = isDOMElement(target) ? target : target.parentElement;

  return Boolean(
    el &&
    !el.closest('input, textarea, select, button, [data-board-toolbar]') &&
    el
      .closest('[contenteditable]')
      ?.matches('[data-editor="true"][contenteditable="true"]')
  );
};

export const getViewPresentation = (editor: RuntimeEditor) =>
  getBoardPresentationToken(editor);

export const readAuthoredView = (
  editor: RuntimeEditor
):
  | Readonly<{
      intent?: 'edit' | 'propose';
      preview?: 'accepted' | 'proposed';
    }>
  | undefined => {
  const opts = (
    editor as {
      readonly options?: {
        readonly authored?: {
          readonly intent?: 'edit' | 'propose';
          readonly mode?: string;
          readonly preview?: 'accepted' | 'proposed';
        };
        readonly projection?: 'accepted' | 'proposed';
      };
    }
  ).options;

  if (opts?.projection === 'accepted' || opts?.projection === 'proposed') {
    return { preview: opts.projection };
  }
  if (opts?.authored) {
    if (
      opts.authored.preview === 'accepted' ||
      opts.authored.preview === 'proposed'
    ) {
      return { preview: opts.authored.preview };
    }
    if (
      opts.authored.intent === 'propose' ||
      opts.authored.mode === 'propose-only'
    ) {
      return { intent: 'propose' };
    }
  }
  try {
    const port = editor.getPort(AuthoredPolicyPort) as
      | {
          readonly getMode?: () => string;
          readonly getViewMode?: () => string;
        }
      | undefined;
    const viewMode = port?.getViewMode?.();

    if (viewMode === 'accepted' || viewMode === 'proposed') {
      return { preview: viewMode };
    }
    if (port?.getMode?.() === 'suggesting') {
      return { intent: 'propose' };
    }
  } catch {
    // ignore
  }

  return undefined;
};

export const isDocumentView = (editor: RuntimeEditor): boolean =>
  Boolean(EDITOR_INTERNALS.get(editor)?.isView);

export const hasNonWritableContributors = (editor: RuntimeEditor): boolean =>
  editor.getPort(LockPolicyPort) !== undefined;

export const isBoardRootNonWritable = (
  editor: RuntimeEditor,
  root: string,
  boardKey: NodeKey
): boolean => {
  const lock = editor.getPort(LockPolicyPort);

  if (!lock) return false;
  if (lock.isRootLocked(root)) return true;
  const boardPath = nodesPath(editor, boardKey);

  return Boolean(boardPath && lock.isPathLocked(boardPath));
};

export const hasNonWritableAt = (
  editor: RuntimeEditor,
  target:
    | NodeKey
    | Readonly<{
        paths: readonly Path[];
        root?: string;
      }>,
  _options?: Readonly<{ includeReadOnly?: boolean }>
): boolean => {
  const lock = editor.getPort(LockPolicyPort);

  if (!lock) return false;
  if (typeof target === 'string' || typeof target === 'number') {
    let found = nodesGet(editor, target, 'main');
    let foundRoot: string | undefined = found ? 'main' : undefined;

    if (!found) {
      const { roots } = valueGet(editor);

      if (roots) {
        for (const rootName of Object.keys(roots)) {
          if (!Object.hasOwn(roots, rootName)) continue;
          const hit = nodesGet(editor, target, rootName);

          if (hit) {
            found = hit;
            foundRoot = rootName;
            break;
          }
        }
      }
    }

    if (found) {
      const node = found[0];

      if (
        isElementNode(node) &&
        (node as { locked?: boolean }).locked === true
      ) {
        return true;
      }

      return lock.isPathLocked(found[1], foundRoot);
    }

    return false;
  }

  return target.paths.some((path) =>
    lock.isPathLocked(path, target.root, { includeDescendants: true })
  );
};

export const subscribeEditorViewState = (
  editor: RuntimeEditor,
  listener: (change: string) => void
): (() => void) =>
  coreSubscribeEditorViewState(editor as CoreEditor, () => {
    listener('readOnly');
    listener('authored');
  });

export const commitHasSnapshot = (commit: Commit): boolean =>
  Boolean(
    commit.changed.document ||
    commit.changed.selection ||
    (commit.steps && commit.steps.length > 0)
  );

export const commitReshaped = (commit: Commit): boolean => {
  if (!commit.changed.document) return false;
  if (!commit.steps || commit.steps.length === 0) return true;

  return commit.steps.some(
    (step) => step.kind !== 'spliceText' && step.kind !== 'setSelection'
  );
};

export const commitHasTextInRoot = (commit: Commit, root: string): boolean => {
  if (!commit.changed.document) return false;
  if (!commit.steps || commit.steps.length === 0) return true;

  return commit.steps.some(
    (step) => step.kind === 'spliceText' && 'root' in step && step.root === root
  );
};

export const commitTopLevelRanges = (
  commit: Commit,
  root: string
): Array<readonly [number, number]> => {
  const indices: number[] = [];

  for (const step of commit.steps ?? []) {
    if ('root' in step && step.root !== root) continue;
    if ('path' in step && Array.isArray(step.path) && step.path.length > 0) {
      indices.push(step.path[0]);
    } else if (step.kind === 'moveNode') {
      if (step.fromRoot === root && step.from.length > 0) {
        indices.push(step.from[0]);
      }
      if (step.toRoot === root && step.to.length > 0) {
        indices.push(step.to[0]);
      }
    }
  }
  if (indices.length === 0) return [];
  const min = Math.min(...indices);
  const max = Math.max(...indices);

  return [[min, max] as const];
};

export const pastedUploadFiles = ({
  files,
  types,
}: Readonly<{
  files?: ArrayLike<File> | null;
  types?: ArrayLike<string> | null;
}>) =>
  Array.from(types ?? []).includes('text/html') ? [] : Array.from(files ?? []);

const IMAGE_URL_RE =
  /^(?:https?:\/\/\S+\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:[?#]\S*)?|data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[A-Za-z0-9+/=]+)$/iu;

const MEDIA_NORMALIZE_PORT: PortToken<
  (type: string, rawUrl: string) => { readonly url: string } | undefined
> = Object.freeze({
  description: 'media.normalizeUrl',
  id:
    /*#__PURE__*/
    Symbol.for('platejs.port.media.normalizeUrl'),
});

export const readImageLink = (
  editor: RuntimeEditor,
  rawText: string
): ElementNode | undefined => {
  const text = rawText.trim();

  if (!text || !IMAGE_URL_RE.test(text)) return undefined;
  const imageType =
    readInstalledBoardNodeType(editor, 'image') ??
    readInstalledBoardNodeType(editor, 'img');
  if (!imageType) return undefined;
  const normalizePort = editor.getPort(MEDIA_NORMALIZE_PORT);
  const normalized = normalizePort ? normalizePort('image', text) : undefined;
  if (!normalized) return undefined;

  return {
    children: [{ text: '' }],
    type: imageType,
    url: normalized.url,
  };
};

export const uploadDraftsOf = (editor: RuntimeEditor, tx: Transaction) =>
  editor.kit?.pluginsByKey?.has(BaseUploadPlugin.key)
    ? {
        admit: (
          files: FileList | readonly File[],
          opts?: { readonly kind?: 'audio' | 'file' | 'image' | 'video' }
        ) => uploadAdmit(tx, files, opts),
      }
    : undefined;

export const getPluginNodeClass = (type?: string): string | undefined =>
  type ? `editor-${type}` : undefined;

const liveRegions = new WeakMap<
  Document,
  { element: HTMLElement; count: number }
>();

export const mountBoardLiveRegion = (doc: Document) => {
  let region = liveRegions.get(doc);
  if (!region) {
    const element = doc.createElement('div');
    element.dataset.boardLive = '';
    element.setAttribute('role', 'status');
    element.setAttribute('aria-live', 'polite');
    Object.assign(element.style, {
      border: '0',
      clipPath: 'inset(50%)',
      height: '1px',
      left: '0',
      margin: '-1px',
      overflow: 'hidden',
      padding: '0',
      position: 'fixed',
      top: '0',
      whiteSpace: 'nowrap',
      width: '1px',
    });
    doc.body.append(element);
    region = { element, count: 0 };
    liveRegions.set(doc, region);
  }
  region.count += 1;
  return () => {
    region.count -= 1;
    if (region.count === 0) {
      region.element.remove();
      liveRegions.delete(doc);
    }
  };
};

export const announceBoardMessage = (host: HTMLElement, text: string): void => {
  const region = liveRegions.get(host.ownerDocument)?.element;
  if (!region) return;
  // Clear first if identical so screen readers and MutationObservers observe repeated utterances.
  if (region.textContent === text) region.textContent = '';
  region.textContent = text;
};

export const insertClipboardData = (
  editor: RuntimeEditor,
  data: DataTransfer
): boolean => coreInsertClipboardData(editor as CoreEditor, data);

export const runWithoutSaving = (
  editor: RuntimeEditor,
  fn: () => void
): void => {
  runHistoryMeta(editor as CoreEditor, { save: false }, fn);
};

export const runWithHistoryMerge = <T>(
  editor: RuntimeEditor,
  fn: () => T
): T => {
  const controls = EDITOR_INTERNALS.get(editor as CoreEditor);
  const stack =
    controls?.historyMetaStack ??
    (controls?.parentEditor
      ? EDITOR_INTERNALS.get(controls.parentEditor)?.historyMetaStack
      : undefined);

  if (!stack) return fn();
  stack.push({ merge: true });
  try {
    return fn();
  } finally {
    stack.pop();
  }
};

export const deselectEditor = (editor: RuntimeEditor): void => {
  coreDeselectEditor(editor as CoreEditor);
};

export const writeSelectionToClipboard = (
  editor: RuntimeEditor,
  data: DataTransfer
): void => {
  coreWriteClipboardSelection(editor as CoreEditor, data);
};

export type ClipboardSliceReadResult =
  | Readonly<{ kind: 'slice'; slice: ContentSlice }>
  | Readonly<{ kind: string }>;

export const readSliceFromClipboard = (
  editor: RuntimeEditor,
  data: DataTransfer
): ClipboardSliceReadResult => {
  const result = coreReadClipboardSlice(editor as CoreEditor, data) as
    | ClipboardSliceReadResult
    | ContentSlice
    | null
    | undefined;

  if (!result || typeof result !== 'object') return { kind: 'empty' };
  if ('kind' in result && typeof result.kind === 'string') {
    return result;
  }

  return { kind: 'slice', slice: result };
};
