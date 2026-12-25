import {
  childrenGet,
  defineFacet,
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  nodeGet,
  type Path,
  pathCompare,
  type Point,
  selectionGet,
  type TextSelection,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';

interface DomLike {
  addEventListener(type: string, fn: (ev: any) => void, opts?: any): void;
  closest?(sel: string): DomLike | null;
  contains?(other: unknown): boolean;
  readonly nodeType?: number;
  readonly parentElement?: DomLike | null;
}

const normalizeRoot = (root: string | undefined): string | undefined =>
  !root || root === 'main' ? undefined : root;

const isEventOwnedByEditable = (
  editable: DomLike,
  target: unknown
): boolean => {
  if (
    !target ||
    typeof target !== 'object' ||
    !('nodeType' in target) ||
    !editable.contains?.(target)
  ) {
    return false;
  }
  const t = target as DomLike;
  const el = t.nodeType === 1 ? t : (t.parentElement ?? null);
  const nearest = el?.closest?.('[data-editor="true"]');
  return nearest === editable || nearest === null;
};

const isStruckAuthoredNode = (node: Descendant | null | undefined): boolean => {
  if (!node || !isTextNode(node)) return false;
  const list = node.authored as
    | ReadonlyArray<{ readonly kind?: string }>
    | undefined;
  return Boolean(Array.isArray(list) && list.some((e) => e?.kind === 'delete'));
};

const findEdgePoint = (
  nodes: readonly Descendant[],
  fromEnd: boolean,
  prefix: readonly number[] = []
): Point | null => {
  for (
    let i = fromEnd ? nodes.length - 1 : 0;
    fromEnd ? i >= 0 : i < nodes.length;
    i += fromEnd ? -1 : 1
  ) {
    const child = nodes[i];
    const path: Path = [...prefix, i];
    if (isTextNode(child)) {
      return { offset: fromEnd ? child.text.length : 0, path };
    }
    if (isElementNode(child) && child.children.length) {
      const inner = findEdgePoint(child.children, fromEnd, path);
      if (inner) return inner;
    }
  }
  return null;
};

const orderedPoints = (sel: TextSelection): readonly [Point, Point] => {
  const cmp = pathCompare(sel.anchor.path, sel.focus.path);
  return cmp < 0 || (cmp === 0 && sel.anchor.offset <= sel.focus.offset)
    ? [sel.anchor, sel.focus]
    : [sel.focus, sel.anchor];
};

const consume = (ev: { preventDefault(): void; stopPropagation(): void }) => {
  // native-override: block direct edits in authored preview mode or collapse struck selection
  ev.preventDefault();
  ev.stopPropagation();
};

/** Feature-owned authored view keyboard and preview-write handlers (DOM-global-free). */
export function authoredViewHandlersFeature() {
  return {
    mount: ({
      editable: el,
      editor,
      root,
    }: {
      readonly editable: DomLike;
      readonly editor: Editor;
      readonly root?: string;
    }) => {
      const normRoot = normalizeRoot(root);
      let composing = false;
      const isPreviewOnly = () =>
        Boolean(EDITOR_INTERNALS.get(editor)?.getActiveProjectionMode?.());

      const onPreviewWriteGuard = (ev: any) => {
        if (!isPreviewOnly() || !isEventOwnedByEditable(el, ev.target)) {
          return;
        }
        if (ev.type === 'keydown') {
          const { altKey, ctrlKey, key, metaKey } = ev;
          if (typeof key !== 'string') return;
          const mod = ctrlKey || metaKey;
          const lower = key.toLowerCase();
          const editing =
            key === 'Backspace' ||
            key === 'Delete' ||
            key === 'Enter' ||
            (!mod && key.length === 1) ||
            (mod && !altKey && (lower === 'x' || lower === 'v')) ||
            (ctrlKey && !metaKey && !altKey && /^[hdkot]$/.test(lower));
          if (!editing) return;
        } else if (ev.type === 'beforeinput') {
          const { inputType } = ev;
          if (
            !ev.cancelable ||
            inputType === 'historyUndo' ||
            inputType === 'historyRedo'
          ) {
            return;
          }
        }
        consume(ev);
      };

      const onAuthoredNavKeyDown = (ev: any) => {
        if (
          ev.defaultPrevented ||
          composing ||
          !isEventOwnedByEditable(el, ev.target)
        ) {
          return;
        }
        const { altKey, ctrlKey, key, metaKey, shiftKey } = ev;
        const docEdge =
          ctrlKey && !metaKey && !altKey && (key === 'Home' || key === 'End');
        if (
          !docEdge &&
          (ctrlKey ||
            metaKey ||
            altKey ||
            shiftKey ||
            (key !== 'ArrowLeft' && key !== 'ArrowRight'))
        ) {
          return;
        }
        const sel = selectionGet(editor);
        if (sel?.kind !== 'text' || normalizeRoot(sel.root) !== normRoot) {
          return;
        }
        let edge: Point | null;
        if (docEdge) {
          edge = findEdgePoint(childrenGet(editor, normRoot), key === 'End');
          if (!edge) return;
        } else {
          if (
            sel.anchor.offset === sel.focus.offset &&
            pathCompare(sel.anchor.path, sel.focus.path) === 0
          ) {
            return;
          }
          const right = key === 'ArrowRight';
          edge = orderedPoints(sel)[right ? 1 : 0];
          const idx = edge.path.at(-1) ?? 0;
          if (right) {
            if (edge.offset !== 0 || !idx) return;
          } else {
            const leaf = nodeGet(editor, edge.path, normRoot);
            if (
              !leaf ||
              !isTextNode(leaf) ||
              edge.offset !== leaf.text.length
            ) {
              return;
            }
          }
          const neighbor = [...edge.path.slice(0, -1), idx + (right ? -1 : 1)];
          if (!isStruckAuthoredNode(nodeGet(editor, neighbor, normRoot))) {
            return;
          }
        }
        consume(ev);
        editor.tx(
          (tx) =>
            tx.setSelection({
              anchor: shiftKey ? sel.anchor : edge,
              focus: edge,
              kind: 'text',
              ...(normRoot !== undefined ? { root: normRoot } : {}),
            }),
          {
            origin: docEdge ? 'input:docEdgeNav' : 'input:collapseStruck',
            save: false,
          }
        );
      };

      const ac = new AbortController();
      const cap = { capture: true, signal: ac.signal };
      el.addEventListener(
        'compositionstart',
        () => {
          composing = true;
        },
        cap
      );
      el.addEventListener(
        'compositionend',
        () => {
          composing = false;
        },
        cap
      );
      for (const name of ['keydown', 'beforeinput', 'paste', 'cut', 'drop']) {
        el.addEventListener(name, onPreviewWriteGuard, cap);
      }
      el.addEventListener('keydown', onAuthoredNavKeyDown, cap);
      return () => ac.abort();
    },
    name: 'authoredViewHandlers',
    optionsKey: 'default',
  };
}

const baseAuthoredViewFeatureFacet =
  /*#__PURE__*/
  defineFacet<ReturnType<typeof authoredViewHandlersFeature>>(
    'authored:viewFeature'
  );

export const authoredViewHandlersFacet =
  /*#__PURE__*/
  Object.freeze({
    ...baseAuthoredViewFeatureFacet,
    [Symbol.for('platejs.react.viewFacetKind')]: (
      list: ReadonlyArray<ReturnType<typeof authoredViewHandlersFeature>>,
      ctx: { features: unknown[] }
    ) => {
      ctx.features.push(...list);
    },
  });
