import { type Range, blockAt, selectionGet, valueGet } from '../core';
import { resolveSelectionRoot } from '../core/selection-root';
import { fromDOMPoint } from '../dom/input/controller';
import { getSelectionForEditable } from '../dom/selection-writes';
import type { MountInspection } from '../dom/types';
import { createBrowserHandleCommands } from './browser-handle/commands';
import { attachBrowserHandleEvents } from './browser-handle/events';
import { createKernelTrace } from './browser-handle/kernel-trace';
import { createBrowserHandleQueries } from './browser-handle/queries';
import { createTextHostRepair } from './browser-handle/text-hosts';
import {
  BROWSER_HANDLE_KEY,
  type BrowserHandle,
  type BrowserHandleContext,
  type BrowserHandleState,
  type PliteBrowserHandleElement,
} from './browser-handle/types';
import { clonePointSafe, createCrashCapsuleRecorder } from './crash-capsule';
import { createPhysicsMonitor } from './physics';

export {
  BROWSER_HANDLE_KEY,
  type BrowserHandle,
  type PliteBrowserHandleElement,
};

/** Attaches browser selection, focus, and coordinate handle hooks to an editable element. */
export function browserHandle(options: MountInspection): () => void {
  const { editable, editor, registerTextHostRepair, root, slotView } = options;

  const state: BrowserHandleState = {
    activeDeleteEpochId: null,
    destroyed: false,
    isComposing: false,
    lastPasteVersion: null,
    nativeInputActive: false,
    nextAnchorId: 1,
    nextEditEpochId: 0,
    pendingBeforeInputClipboardKind: null,
    pendingBeforeInputEntry: null,
    pendingBeforeInputTextInsert: false,
    pendingCutEntry: null,
    pendingCutSelBefore: null,
    pendingDeferredTextInsertRepair: null,
    physicsMonitor: null,
    rangeAnchors: new Map(),
    recordedRepairSelChangeEpoch: null,
    repairScheduled: false,
    repairing: false,
    sawBeforeInputInsertData: false,
    skipSelectionSync: false,
  };

  const scheduleMicrotask = (fn: () => void) => {
    queueMicrotask(() => {
      if (state.destroyed) return;
      fn();
    });
  };

  const readCurrentModelRange = (): Range | null => {
    const sel = selectionGet(editor);
    if (!sel || sel.kind !== 'text') return null;
    const rawSelRoot = resolveSelectionRoot(sel);
    const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
    const viewRoot = root === 'main' ? undefined : root;
    if (selRoot !== viewRoot) return null;
    return {
      anchor: clonePointSafe(sel.anchor),
      focus: clonePointSafe(sel.focus),
    };
  };

  const doc = editable.ownerDocument;
  if (!editable.hasAttribute('data-editor-node')) {
    editable.setAttribute('data-editor-node', 'value');
  }
  const getBlock = (idx: number) => blockAt(editor, idx, root);

  const crashCapsule = createCrashCapsuleRecorder({
    getViewport: () => ({
      height: doc.defaultView?.innerHeight ?? 0,
      width: doc.defaultView?.innerWidth ?? 0,
    }),
    initialDoc: valueGet(editor),
    isVirtualized: slotView.isVirtualized,
    root: root ?? 'main',
  });

  const kernelTrace = createKernelTrace(editor, root, () => state.isComposing);
  const syncTextHostsAndRepair = createTextHostRepair(options, doc, state);

  syncTextHostsAndRepair(false);
  registerTextHostRepair(() => syncTextHostsAndRepair(false));

  const resolveDOMSelectionRange = (): Range | null => {
    const domSel = getSelectionForEditable(editable);
    if (!domSel || domSel.rangeCount === 0) return null;
    const anchor = fromDOMPoint(
      editable,
      getBlock,
      domSel.anchorNode,
      domSel.anchorOffset
    );
    const focus = fromDOMPoint(
      editable,
      getBlock,
      domSel.focusNode,
      domSel.focusOffset
    );
    if (!anchor || !focus) return null;
    return { anchor, focus };
  };

  let takeMutationRecords = () => {};
  const ctx: BrowserHandleContext = {
    crashCapsule,
    doc,
    getBlock,
    kernelTrace,
    options,
    readCurrentModelRange,
    resolveDOMSelectionRange,
    scheduleMicrotask,
    state,
    syncTextHostsAndRepair,
    takeMutationRecords: () => takeMutationRecords(),
  };

  const events = attachBrowserHandleEvents(ctx);
  ({ takeMutationRecords } = events);

  const queries = createBrowserHandleQueries(ctx);
  const commands = createBrowserHandleCommands(ctx);
  const handle = { ...queries, ...commands };

  state.physicsMonitor = createPhysicsMonitor(
    {
      editable,
      editor,
      getDOMSelection: resolveDOMSelectionRange,
      getInputState: () => handle.getInputState(),
      getModelRange: () => handle.getSelection(),
      isComposing: () => state.isComposing,
      isVirtualized: slotView.isVirtualized,
      root,
    },
    (violation) => {
      crashCapsule.push({
        kind: 'physics-violation',
        selectionAfter: readCurrentModelRange(),
        violation,
      });
    }
  );

  (editable as unknown as Record<string, unknown>)[BROWSER_HANDLE_KEY] = handle;

  return () => {
    state.destroyed = true;
    registerTextHostRepair(null);
    events.detach();
    for (const anchorHandle of state.rangeAnchors.values()) {
      anchorHandle.destroy();
    }
    state.rangeAnchors.clear();
    const record = editable as unknown as Record<string, unknown>;
    if (record[BROWSER_HANDLE_KEY] === handle) {
      record[BROWSER_HANDLE_KEY] = undefined;
    }
  };
}
