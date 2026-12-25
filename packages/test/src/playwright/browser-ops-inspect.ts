import { createEditorBrowserDom } from './browser-ops-dom';
import { createEditorInspectHelpers } from './browser-ops-inspect-dom';
import type { InspectBrowserOpArg } from './browser-ops-types';
import { readBlockTextWithLengths } from './dom-eval-helpers';
import { composeCachedBrowserOp } from './page-evaluator';
import type {
  BrowserDisplayedSelectionSnapshot,
  EditorSnapshot,
} from './types';

export const INSPECT_BROWSER_OP_SLOT = '__EDITOR_BROWSER_INSPECT_OP__';

type InspectBrowserOpDeps = {
  createDom: typeof createEditorBrowserDom;
  createInspect: typeof createEditorInspectHelpers;
  readBlockText: typeof readBlockTextWithLengths;
};

function executeInspectBrowserOp(
  deps: InspectBrowserOpDeps,
  element: HTMLElement,
  arg: InspectBrowserOpArg
): unknown {
  const dom = deps.createDom(element, arg.key);
  const inspect = deps.createInspect(element, dom, deps.readBlockText);
  const { handle } = dom;

  switch (arg.op) {
    case 'blockTexts': {
      return inspect.readBlockTexts();
    }
    case 'clickTextOffsetPoint': {
      return inspect.resolveClickTextOffsetPoint(arg.path, arg.offset);
    }
    case 'clickTextPathRangePoint': {
      return inspect.resolveClickTextPathRangePoint(
        arg.path,
        arg.startOffset,
        arg.endOffset,
        arg.xAffinity
      );
    }
    case 'displayedSelection': {
      const selection = dom.getSelection();
      const nativeText = dom.normalizeText(selection?.toString() ?? '');
      const viewSelection = handle?.getViewSelection?.() ?? null;
      const markers = Array.from(
        element.querySelectorAll('[data-editor-view-selection="true"]')
      );
      const nativeSelection = dom.readNativeSelection(selection, false);
      const viewAnchor = dom.toViewPoint(viewSelection?.anchor);
      const viewFocus = dom.toViewPoint(viewSelection?.focus);
      const hasNativeEditorSelection =
        Boolean(nativeSelection) && nativeText.length > 0;
      const normalizedView =
        viewAnchor && viewFocus
          ? { anchor: viewAnchor, focus: viewFocus }
          : null;
      const isExpanded =
        Boolean(nativeSelection) &&
        !dom.pointsEqual(nativeSelection?.anchor, nativeSelection?.focus);
      const source =
        isExpanded || (nativeSelection && !normalizedView)
          ? 'native'
          : normalizedView
            ? 'view'
            : nativeSelection
              ? 'native'
              : 'none';
      return {
        displayed:
          source === 'native'
            ? nativeSelection
            : source === 'view'
              ? normalizedView
              : null,
        doubleHighlighted: hasNativeEditorSelection && markers.length > 0,
        hasVisibleEditorSelection:
          hasNativeEditorSelection || markers.length > 0,
        hasVisibleSelection: nativeText.length > 0 || markers.length > 0,
        model: handle?.getSelection?.() ?? null,
        native: {
          collapsed: selection?.isCollapsed ?? null,
          rangeCount: selection?.rangeCount ?? 0,
          selection: nativeSelection,
          textLength: nativeText.length,
        },
        source,
        view: {
          active: Boolean(normalizedView),
          anchor: viewAnchor,
          focus: viewFocus,
          markerCount: markers.length,
          markerPaths: markers.map((marker) => {
            const owner = marker.closest('[data-editor-node="text"]');
            const path = owner ? dom.resolveOwnerPath(owner, false) : null;
            return path ? path.join(',') : null;
          }),
          markerRects: markers.map((marker) => {
            const r = marker.getBoundingClientRect();
            return { height: r.height, width: r.width, x: r.x, y: r.y };
          }),
          selection: normalizedView,
          textLength: markers.reduce(
            (sum, m) => sum + dom.normalizeText(m.textContent ?? '').length,
            0
          ),
        },
      } satisfies BrowserDisplayedSelectionSnapshot;
    }
    case 'placeholderShape': {
      return inspect.readPlaceholderShape(arg.selector);
    }
    case 'renderedBlocks': {
      return inspect.readRenderedBlocks(arg.blockIndex);
    }
    case 'scrollAndCheckMaterialized': {
      handle?.scrollPathIntoView?.(arg.path, arg.align ?? 'center');
      return Boolean(dom.findTextElement(arg.path, { ownRootOnly: false }));
    }
    case 'snapshot': {
      const selection = dom.getSelection();
      return {
        blockTexts: inspect.readBlockTexts(),
        domSelection: dom.readDOMSelection(selection),
        focusOwner: dom.readFocusOwner(),
        history: handle?.getHistory ? handle.getHistory() : null,
        kernelTrace: handle?.getKernelTrace ? handle.getKernelTrace() : [],
        lastCommit: handle?.getLastCommit ? handle.getLastCommit() : null,
        placeholderShape: inspect.readPlaceholderShape(),
        renderedBlocks:
          arg.includeRenderedBlocks === false
            ? []
            : inspect.readRenderedBlocks(),
        selectedText: dom.normalizeText(selection?.toString() ?? ''),
        selection: handle?.getSelection
          ? handle.getSelection()
          : dom.readNativeSelection(selection, true),
        text: element.textContent ?? '',
      } satisfies EditorSnapshot & { history: unknown };
    }
    default: {
      return null;
    }
  }
}

export const runEditorInspectOp = composeCachedBrowserOp<
  InspectBrowserOpArg,
  InspectBrowserOpDeps
>(
  'runEditorInspectOp',
  INSPECT_BROWSER_OP_SLOT,
  {
    createDom: createEditorBrowserDom,
    createInspect: createEditorInspectHelpers,
    readBlockText: readBlockTextWithLengths,
  },
  executeInspectBrowserOp
);
