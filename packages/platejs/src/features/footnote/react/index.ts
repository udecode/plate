import React, {
  type HTMLAttributes,
  type ReactElement,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  caretInto,
  definePlugin,
  type Editor,
  elementOf,
  type ElementNode,
  findAbove,
  getPluginStore,
  isElementNode,
  keymap,
  type NodeKey,
  point,
  rangeOf,
  select,
  selectionOf,
} from '../../../core';
import {
  blurEditor,
  focusEditor,
  resolveDOMNode,
  scrollEditorIntoView,
} from '../../../dom';
import {
  FootnotePlugin as CoreFootnotePlugin,
  FootnoteDefinitionPlugin,
  footnoteDefinition,
  footnoteDefinitions,
  footnoteInsert,
  footnoteLabel,
  footnoteNextRef,
  footnotePageFlowIndex,
  footnoteReferences,
  type FootnotePluginState,
  formatFootnoteOrdinal,
  getPagedFootnoteHostEditor,
  getPagedFootnoteOrdinals,
  getProjectedFootnoteTarget,
  type PagedFootnoteRenderContext,
  paginationFlowSource,
  paginationFootnotesRenderer,
  subscribePagedFootnoteOrdinals,
} from '../../../features/footnote';
import { useEditor, useOptionalEditor } from '../../../react/context';
import { EditorRoot } from '../../../react/editor-root';
import { PlateView, type PlateViewProps } from '../../../react/plate-view';
import { useEditorReadOnly, useEditorSelector } from '../../../react/selectors';

export { FootnoteDefinitionPlugin };

const NOOP = () => {};
const NOOP_SUBSCRIBE = () => NOOP;

function escapeCssAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\\n\r\f]/gu, '\\$&');
}

function extractNodeRef(node: ElementNode): string {
  if (typeof node.ref === 'string' && node.ref.trim().length > 0) {
    return node.ref;
  }
  if (
    typeof node.footnoteId === 'string' &&
    node.footnoteId.trim().length > 0
  ) {
    return node.footnoteId;
  }
  return '';
}

function isFootnoteDefinitionNode(node: unknown): node is ElementNode {
  return (
    isElementNode(node) &&
    (node.type === 'footnoteDefinition' || node.type === 'footnote_definition')
  );
}

const FootnoteHostContext = React.createContext<Editor | null>(null);

/** Return the enclosing paginated host editor when inside a projected page-bottom footnote band, or the current editor otherwise. */
export function useFootnoteHostEditor(): Editor {
  const editor = useEditor();
  const ctxHost = React.useContext(FootnoteHostContext);
  return ctxHost ?? getPagedFootnoteHostEditor(editor);
}

/** Resolve the visible DOM element for a footnote node key, preferring a projected page-bottom band when active. */
export function resolveFootnoteTargetDOMNode(
  editor: Editor,
  key: NodeKey | string
): HTMLElement | null;
export function resolveFootnoteTargetDOMNode(
  footnoteId: NodeKey | string
): HTMLElement | null;
export function resolveFootnoteTargetDOMNode(
  editorOrId: Editor | NodeKey | string,
  key?: NodeKey | string
): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const isEditorArg =
    typeof editorOrId === 'object' &&
    editorOrId !== null &&
    'state' in editorOrId;
  if (isEditorArg && key !== undefined) {
    const hostEditor = getPagedFootnoteHostEditor(editorOrId);
    const projected = getProjectedFootnoteTarget(hostEditor, String(key));
    if (projected) {
      const projectedNode = resolveDOMNode(
        projected.lensEditor,
        key as NodeKey
      );
      if (projectedNode instanceof HTMLElement) return projectedNode;
    }
    const resolved = resolveDOMNode(hostEditor, key as NodeKey);
    if (resolved instanceof HTMLElement) return resolved;
  }
  const rawTarget = isEditorArg ? (key ?? '') : editorOrId;
  const targetId =
    typeof rawTarget === 'string' || typeof rawTarget === 'number'
      ? String(rawTarget)
      : '';
  if (!targetId) return null;
  const escaped = escapeCssAttrValue(targetId);
  return document.querySelector(`[data-footnote-def="${escaped}"]`);
}

type PagedFootnoteEntry = Readonly<{
  definitionKey: NodeKey;
  ref: string;
}>;

const samePagedEntries = (
  left: readonly PagedFootnoteEntry[],
  right: readonly PagedFootnoteEntry[]
): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every(
      (item, i) =>
        item.definitionKey === right[i].definitionKey &&
        item.ref === right[i].ref
    ));

/** Props for `PagedFootnotesBand`, the live page-bottom footnote band rendered above each page footer. */
export interface PagedFootnotesBandProps extends Omit<
  HTMLAttributes<HTMLElement>,
  'children'
> {
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly dividerClassName?: string;
  readonly editorClassName?: string;
  readonly footnotes?: ReadonlyArray<Readonly<{ id?: string; ref?: string }>>;
  readonly page?: Readonly<{
    footnotes?: ReadonlyArray<Readonly<{ id?: string; ref?: string }>>;
    index?: number;
  }>;
  readonly pageIndex?: number;
}

/** Live page-bottom footnote band displaying the footnotes cited on one paginated page. */
export function PagedFootnotesBand({
  children,
  className,
  dividerClassName,
  editorClassName,
  footnotes,
  page,
  pageIndex,
  style,
  ...props
}: PagedFootnotesBandProps): ReactElement | null {
  const hostEditor = useEditor();
  const readOnly = useEditorReadOnly();
  const containerRef = useRef<HTMLElement | null>(null);
  const rawItems = footnotes ?? page?.footnotes;
  const items = React.useMemo(() => rawItems ?? [], [rawItems]);
  const resolvedPageIndex = pageIndex ?? page?.index ?? 0;

  const selectEntries = useCallback(
    (current: Editor): readonly PagedFootnoteEntry[] => {
      if (items.length === 0) return [];
      const defs = footnoteDefinitions(current);
      const byKey = new Map(defs.map((d) => [String(d.key), d] as const));
      const byRef = new Map<string, (typeof defs)[number]>();
      for (const d of defs) {
        const ref = extractNodeRef(d.node);
        if (ref && !byRef.has(ref)) byRef.set(ref, d);
      }

      const resolved: PagedFootnoteEntry[] = [];
      const seen = new Set<string>();
      for (const item of items) {
        const lookupKey = item.id ?? '';
        const matchedByKey = lookupKey ? byKey.get(lookupKey) : undefined;
        if (matchedByKey && !seen.has(String(matchedByKey.key))) {
          seen.add(String(matchedByKey.key));
          resolved.push({
            definitionKey: matchedByKey.key,
            ref: extractNodeRef(matchedByKey.node),
          });
          continue;
        }
        const refCandidate = item.ref ?? lookupKey;
        const matchedByRef = refCandidate ? byRef.get(refCandidate) : undefined;
        if (matchedByRef && !seen.has(String(matchedByRef.key))) {
          seen.add(String(matchedByRef.key));
          resolved.push({
            definitionKey: matchedByRef.key,
            ref: refCandidate,
          });
        }
      }
      return resolved;
    },
    [items]
  );

  const entries = useEditorSelector(selectEntries, {
    dependsOn: ['document'],
    equalityFn: samePagedEntries,
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing
      ) {
        return;
      }
      // native-override: Escape exits footnote band back to the body citation.
      event.preventDefault();
      event.stopPropagation();

      const activeRef = entries[0]?.ref;
      if (
        !activeRef ||
        !footnoteFocusReference(hostEditor, { ref: activeRef })
      ) {
        blurEditor(hostEditor);
        focusEditor(hostEditor);
      }
    };

    el.addEventListener('keydown', handleKeyDown);
    return () => {
      el.removeEventListener('keydown', handleKeyDown);
    };
  }, [entries, hostEditor]);

  if (entries.length === 0) return null;

  return React.createElement(
    'aside',
    {
      ...props,
      'aria-label': `Page ${resolvedPageIndex + 1} footnotes`,
      className,
      'data-page-index': resolvedPageIndex,
      'data-slot': 'page-footnotes',
      ref: containerRef,
      style: className
        ? style
        : {
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            width: '100%',
            ...style,
          },
    },
    React.createElement('div', {
      'aria-hidden': 'true',
      className: dividerClassName,
      'data-slot': 'page-footnotes-divider',
      style: dividerClassName
        ? undefined
        : {
            borderTop: '1px solid var(--border, rgba(0, 0, 0, 0.16))',
            marginBottom: 6,
            marginTop: 5,
            maxWidth: 160,
            width: '33%',
          },
    }),
    React.createElement(
      FootnoteHostContext.Provider,
      { value: hostEditor },
      React.createElement(
        EditorRoot,
        { editor: hostEditor, nested: true, readOnly },
        React.createElement(PlateView, {
          'aria-label': `Page ${resolvedPageIndex + 1} footnotes`,
          className: editorClassName,
          'data-slot': 'page-footnotes-editor',
          onMouseDown: (event: React.MouseEvent) => event.stopPropagation(),
          onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
          readOnly,
          style: editorClassName ? undefined : { outline: 'none' },
        } as PlateViewProps)
      ),
      children
    )
  );
}

const renderDefaultPagedFootnotes = (props: PagedFootnoteRenderContext) =>
  React.createElement(PagedFootnotesBand, props);

/** Focuses and scrolls to the footnote definition matching `ref` in `editor`. */
export function footnoteFocusDefinition(
  editor: Editor,
  {
    readOnly: explicitReadOnly,
    ref,
  }: Readonly<{
    readOnly?: boolean;
    ref: string;
  }>
): boolean {
  if (!ref) return false;
  const hostEditor = getPagedFootnoteHostEditor(editor);
  const defEntry = footnoteDefinition(hostEditor, { ref });
  if (!defEntry) return false;

  const isReadOnly = explicitReadOnly === true || hostEditor.readOnly;
  const targetPoint = point(defEntry.pos + 1, defEntry.root);

  if (!isReadOnly) {
    const res = hostEditor.updateResult(
      (tx) => caretInto(tx, defEntry.pos + 1, defEntry.root, 1),
      { save: false }
    );
    if (res.status === 'refused') return false;
    focusEditor(hostEditor, { root: defEntry.root });
  }

  const domNode = resolveFootnoteTargetDOMNode(hostEditor, defEntry.key);
  if (domNode && typeof domNode.scrollIntoView === 'function') {
    domNode.scrollIntoView({ block: 'nearest' });
  } else {
    void scrollEditorIntoView(hostEditor, targetPoint);
  }
  return true;
}

/** Focuses and scrolls to an inline footnote reference matching `ref` in `editor`. */
export function footnoteFocusReference(
  editor: Editor,
  {
    index = 0,
    readOnly: explicitReadOnly,
    ref,
  }: Readonly<{
    index?: number;
    readOnly?: boolean;
    ref: string;
  }>
): boolean {
  if (!ref) return false;
  const hostEditor = getPagedFootnoteHostEditor(editor);
  const refs = footnoteReferences(hostEditor, { ref });
  const target = refs[index] ?? refs[0];
  if (!target) return false;

  const isReadOnly = explicitReadOnly === true || hostEditor.readOnly;
  const afterPoint = point(target.pos + 1, target.root);

  if (!isReadOnly) {
    hostEditor.update(
      (tx) => {
        const blk = elementOf(tx, target.key);
        if (blk) {
          select(tx, point(blk.end + 1, blk.root));
        } else {
          select(tx, afterPoint);
        }
      },
      { save: false }
    );
    focusEditor(hostEditor, { root: target.root });
  }

  void scrollEditorIntoView(hostEditor, afterPoint);
  return true;
}

/** Configuration options for the React footnote plugin. */
export interface FootnoteReactPluginConfigOptions {
  readonly enabled?: boolean;
  readonly initialState?: Partial<FootnotePluginState>;
}

/** React plugin for inline footnote reference markers. */
export const FootnotePlugin = definePlugin<FootnoteReactPluginConfigOptions>({
  build: () => [
    paginationFlowSource.provide(footnotePageFlowIndex, CoreFootnotePlugin.key),
    paginationFootnotesRenderer.provide(
      renderDefaultPagedFootnotes,
      CoreFootnotePlugin.key
    ),
    keymap(CoreFootnotePlugin.key, {
      exitDefinition: {
        handler: ({ editor }): boolean => {
          if (editor.readOnly) return false;
          const sel = rangeOf(selectionOf(editor));
          if (!sel) return false;
          const def = findAbove(editor, isFootnoteDefinitionNode, sel.anchor);
          if (!def) return false;
          const ref = extractNodeRef(def.node);
          if (!ref) return false;
          return footnoteFocusReference(editor, { ref });
        },
        keys: 'escape',
        priority: -10,
      },
      insert: {
        handler: ({ editor }): boolean => {
          if (editor.readOnly || !selectionOf(editor)) return false;
          const nextRef = footnoteNextRef(editor);
          if (!nextRef) return false;
          const inserted = footnoteInsert(editor, {
            focusDefinition: false,
            ref: nextRef,
          });
          if (!inserted || !footnoteDefinition(editor, { ref: nextRef })) {
            return false;
          }
          footnoteFocusDefinition(editor, { ref: nextRef });
          return true;
        },
        keys: ['mod+alt+keyf', 'mod+alt+f'],
      },
    }),
  ],
  key: CoreFootnotePlugin.key,
  requires: [CoreFootnotePlugin],
});

function computeFootnoteLabel(hostEditor: Editor | null, ref: string): string {
  if (!ref) return '';
  if (!hostEditor) return ref;
  try {
    const state = getPluginStore(
      hostEditor,
      CoreFootnotePlugin
    ).get() as Partial<FootnotePluginState>;
    const numbering = state?.numbering ?? 'document';
    const numberingFormat = state?.numberingFormat ?? 'decimal';

    if (numbering === 'literal') return ref;
    if (numbering === 'page') {
      const pagedOrdinals = getPagedFootnoteOrdinals(hostEditor);
      if (pagedOrdinals !== null) {
        const canonicalDef = footnoteDefinition(hostEditor, { ref });
        if (canonicalDef) {
          const pageOrdinal = pagedOrdinals.get(canonicalDef.key);
          if (pageOrdinal !== undefined) {
            return formatFootnoteOrdinal(pageOrdinal, numberingFormat);
          }
        }
        return ref;
      }
    }
    const computed = footnoteLabel(hostEditor, { ref }, state);
    if (computed !== undefined) return computed;
  } catch {
    // Fall through to literal ref.
  }
  return ref;
}

function subscribeFootnoteLabelChanges(
  hostEditor: Editor,
  onChange: () => void
): () => void {
  const unsubDoc = hostEditor.subscribe(onChange);
  const unsubOrdinals = subscribePagedFootnoteOrdinals(hostEditor, onChange);
  let unsubStore = NOOP;
  try {
    unsubStore = getPluginStore(hostEditor, CoreFootnotePlugin).subscribe(
      onChange
    );
  } catch {
    // Store unavailable.
  }
  return () => {
    unsubDoc();
    unsubStore();
    unsubOrdinals();
  };
}

/** Resolves the rendered display label for a footnote reference or index. */
export function useFootnoteLabel(
  input: number | Readonly<{ ref: string }> = 1
): string {
  const currentEditor = useOptionalEditor();
  const ctxHost = React.useContext(FootnoteHostContext);
  const hostEditor =
    ctxHost ??
    (currentEditor ? getPagedFootnoteHostEditor(currentEditor) : null);
  const numeric = typeof input === 'number' ? String(input) : null;
  const ref =
    numeric === null ? ((input as Readonly<{ ref: string }>).ref ?? '') : '';

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (numeric !== null || !hostEditor) return NOOP_SUBSCRIBE();
      return subscribeFootnoteLabelChanges(hostEditor, onChange);
    },
    [hostEditor, numeric]
  );

  const getSnapshot = useCallback(
    () => (numeric !== null ? numeric : computeFootnoteLabel(hostEditor, ref)),
    [hostEditor, numeric, ref]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
