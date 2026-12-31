import React, {
  type HTMLAttributes,
  type ReactElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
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
import { selectionRoot } from '../../../core/tree-selection';
import {
  focusEditor,
  getActiveElement,
  type Mounted,
  mountsOf,
  resolveDOMNode,
  scrollEditorIntoView,
} from '../../../dom';
import {
  FootnotePlugin as CoreFootnotePlugin,
  FootnoteDefinitionPlugin,
  footnoteDefinition,
  footnoteInsert,
  footnoteLabel,
  footnoteNextRef,
  footnotePageFlowIndex,
  footnoteReferences,
  type FootnotePluginState,
  getPagedFootnoteHostEditor,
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
import {
  addFootnoteBand,
  confineToNote,
  extractFootnoteRef,
  type FootnoteBand,
  footnoteBandWith,
  isFootnoteDefinitionType,
  selectedTopBlock,
  topFootnote,
  topFootnotes,
} from '../model';

export { FootnoteDefinitionPlugin };

const NOOP = () => {};
const NOOP_SUBSCRIBE = () => NOOP;
const BAND_STYLE = {
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  width: '100%',
} as const;
const DIVIDER_STYLE = {
  borderTop: '1px solid var(--border, rgba(0, 0, 0, 0.16))',
  marginBottom: 6,
  marginTop: 5,
  maxWidth: 160,
  width: '33%',
} as const;

const escapeCssAttrValue = (value: string): string =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\\n\r\f]/gu, '\\$&');

const extractNodeRef = (node: ElementNode): string => {
  const ref = extractFootnoteRef(node);
  return ref.trim().length > 0 ? ref : '';
};

const isFootnoteDefinitionNode = (node: unknown): node is ElementNode =>
  isElementNode(node) && isFootnoteDefinitionType(node.type);

const FootnoteHostContext = React.createContext<Editor | null>(null);

/** Return the enclosing paginated host editor when inside a projected page-bottom footnote band, or the current editor otherwise. */
export function useFootnoteHostEditor(): Editor {
  const editor = useEditor();
  return (
    React.useContext(FootnoteHostContext) ?? getPagedFootnoteHostEditor(editor)
  );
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
  const isEditor =
    typeof editorOrId === 'object' &&
    editorOrId !== null &&
    'state' in editorOrId;
  if (isEditor && key !== undefined) {
    const host = getPagedFootnoteHostEditor(editorOrId);
    const projected = getProjectedFootnoteTarget(host, String(key));
    const node =
      (projected && resolveDOMNode(projected.lensEditor, key as NodeKey)) ||
      resolveDOMNode(host, key as NodeKey);
    if (node instanceof HTMLElement) return node;
  }
  const raw = isEditor ? (key ?? '') : editorOrId;
  const id =
    typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
  return id
    ? document.querySelector(`[data-footnote-def="${escapeCssAttrValue(id)}"]`)
    : null;
}

type PagedFootnoteEntry = Readonly<{ definitionKey: NodeKey; ref: string }>;

const isBandView = ({ host }: Mounted) =>
  !!host.closest('[data-slot="page-footnotes"]');
const hasFocus = ({ host }: Mounted) =>
  getActiveElement(host.ownerDocument) === host;
const bodyViewOf = (editor: Editor, root?: string) =>
  [...mountsOf(editor)].find((each) => each.root === root && !isBandView(each));

function focusSelection(editor: Editor): void {
  const top = selectedTopBlock(editor.state);
  const range = rangeOf(selectionOf(editor));
  const root = range ? selectionRoot(range) : undefined;
  const view =
    (top && footnoteBandWith(editor, top.key)) ??
    bodyViewOf(editor, root)?.view;
  if (view) view.focus();
  else focusEditor(editor, { root });
}

type ViewportPolicy = Exclude<PlateViewProps['virtual'], boolean | undefined>;
type Coverage = ReturnType<NonNullable<ViewportPolicy['visible']>>[number];

function createBand(initial: readonly PagedFootnoteEntry[]) {
  let entries = initial;
  let keys: ReadonlySet<NodeKey> = new Set();
  let settle: (() => void) | null = null;
  let redraw: (() => void) | null = null;
  const policy: ViewportPolicy = {
    visible(doc) {
      const size = doc.size();
      const coverage: Coverage[] = [];
      const cover = (
        from: number,
        to: number,
        reason: 'app-collapse' | 'mounted'
      ) => {
        if (from >= to) return;
        const isShown = reason === 'mounted';
        coverage.push({
          copyPolicy: isShown ? 'model' : 'exclude',
          range: { anchor: point(from), focus: point(to, undefined, -1) },
          reason,
          selectionPolicy: isShown ? 'native' : 'skip',
        });
      };
      let done = 0;
      const indexes = entries
        .flatMap(({ definitionKey }) => {
          const at = doc.node(definitionKey)?.at;
          return (at && doc.path(at)?.path[0]) ?? [];
        })
        .sort((a, b) => a - b);
      for (const index of indexes) {
        const from = doc.point([index], 0)?.pos ?? size;
        cover(done, from, 'app-collapse');
        done = doc.point([index + 1], 0)?.pos ?? size;
        cover(from, done, 'mounted');
      }
      cover(done, size, 'app-collapse');
      return coverage;
    },
  };

  function connect(mounted: Mounted): () => void {
    const { editor, host, view } = mounted;
    let active: NodeKey | null = null;
    let isWaiting = false;
    const band: FootnoteBand = {
      get active() {
        return active;
      },
      editor,
      focus: () => view.focus(),
      hasFocus: () => hasFocus(mounted),
      get keys() {
        return keys;
      },
    };
    const follow = () => {
      const holder = [...mountsOf(editor)].find(hasFocus);
      if (!holder) return;
      isWaiting = holder === mounted && view.composing;
      if (holder.view.composing) return;
      if (holder === mounted) {
        const next = confineToNote(band, editor.state);
        if (next) editor.update((tx) => select(tx, next), { save: false });
      }
      const top = selectedTopBlock(editor.state);
      if (!top) return;
      const at =
        rangeOf(selectionOf(editor))?.focus ?? point(top.start, top.root);
      if (holder === mounted && keys.has(top.key)) active = top.key;
      else if (!holder.view.toDOM(at)) focusSelection(editor);
    };
    const queue = () => queueMicrotask(follow);
    settle = queue;
    redraw = () => view.decorate();
    const stops = [
      addFootnoteBand(band),
      editor.subscribe(() => {
        if (hasFocus(mounted)) queue();
      }),
      view.subscribe(() => {
        if (isWaiting && !view.composing) queue();
      }),
    ];
    return () => {
      const { ownerDocument } = host;
      const isLeft = hasFocus(mounted);
      settle = null;
      redraw = null;
      for (const stop of stops) stop();
      if (!isLeft) return;
      queueMicrotask(() => {
        const focused = getActiveElement(ownerDocument);
        if (!focused || focused === ownerDocument.body) focusSelection(editor);
      });
    };
  }

  return {
    connect,
    policy,
    show(next: readonly PagedFootnoteEntry[]) {
      entries = next;
      keys = new Set(next.map(({ definitionKey }) => definitionKey));
      redraw?.();
      settle?.();
    },
  };
}

function FootnoteBandEditor({
  className,
  entries,
  label,
  readOnly,
}: Readonly<{
  className?: string;
  entries: readonly PagedFootnoteEntry[];
  label: string;
  readOnly: boolean;
}>) {
  const [band] = useState(() => createBand(entries));
  const [mounted, setMounted] = useState<Mounted | null>(null);
  const isClient = useSyncExternalStore(
    NOOP_SUBSCRIBE,
    () => true,
    () => false
  );
  useLayoutEffect(
    () => (mounted ? band.connect(mounted) : undefined),
    [band, mounted]
  );
  useLayoutEffect(() => band.show(entries), [band, entries, mounted]);
  if (!isClient) return null;
  return React.createElement(PlateView, {
    'aria-label': label,
    className,
    'data-slot': 'page-footnotes-editor',
    onMount: setMounted,
    onMouseDown: (event: React.MouseEvent) => event.stopPropagation(),
    onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
    readOnly,
    style: className ? undefined : { outline: 'none' },
    virtual: band.policy,
  } as PlateViewProps);
}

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
      const { state } = current;
      const resolved = new Map<NodeKey, PagedFootnoteEntry>();
      for (const { id = '', ref = id } of items) {
        const byKey = topFootnote(state, id);
        const note =
          byKey && !resolved.has(byKey.key)
            ? byKey
            : topFootnotes(state.doc).find(
                (each) => !!ref && extractNodeRef(each.node) === ref
              );
        if (!note || resolved.has(note.key)) continue;
        resolved.set(note.key, {
          definitionKey: note.key,
          ref: note === byKey ? extractNodeRef(note.node) : ref,
        });
      }
      return [...resolved.values()];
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
      const top = selectedTopBlock(hostEditor.state);
      const activeRef = (
        entries.find(({ definitionKey }) => definitionKey === top?.key) ??
        entries[0]
      )?.ref;
      if (
        !activeRef ||
        !footnoteFocusReference(hostEditor, { ref: activeRef })
      ) {
        bodyViewOf(hostEditor)?.view.focus();
      }
    };
    el.addEventListener('keydown', handleKeyDown);
    return () => el.removeEventListener('keydown', handleKeyDown);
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
      style: className ? style : { ...BAND_STYLE, ...style },
    },
    React.createElement('div', {
      'aria-hidden': 'true',
      className: dividerClassName,
      'data-slot': 'page-footnotes-divider',
      style: dividerClassName ? undefined : DIVIDER_STYLE,
    }),
    React.createElement(
      FootnoteHostContext.Provider,
      { value: hostEditor },
      React.createElement(
        EditorRoot,
        { editor: hostEditor, nested: true, readOnly },
        React.createElement(FootnoteBandEditor, {
          className: editorClassName,
          entries,
          label: `Page ${resolvedPageIndex + 1} footnotes`,
          readOnly,
        })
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
  }: Readonly<{ readOnly?: boolean; ref: string }>
): boolean {
  if (!ref) return false;
  const hostEditor = getPagedFootnoteHostEditor(editor);
  const defEntry = footnoteDefinition(hostEditor, { ref });
  if (!defEntry) return false;
  const targetPoint = point(defEntry.pos + 1, defEntry.root);
  if (explicitReadOnly !== true && !hostEditor.readOnly) {
    const res = hostEditor.updateResult(
      (tx) => caretInto(tx, defEntry.pos + 1, defEntry.root, 1),
      { save: false }
    );
    if (res.status === 'refused') return false;
    focusSelection(hostEditor);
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
  }: Readonly<{ index?: number; readOnly?: boolean; ref: string }>
): boolean {
  if (!ref) return false;
  const hostEditor = getPagedFootnoteHostEditor(editor);
  const refs = footnoteReferences(hostEditor, { ref });
  const target = refs[index] ?? refs[0];
  if (!target) return false;
  const afterPoint = point(target.pos + 1, target.root);
  const body = bodyViewOf(hostEditor, target.root);
  if (explicitReadOnly !== true && !hostEditor.readOnly) {
    hostEditor.update(
      (tx) => {
        const blk = elementOf(tx, target.key);
        select(tx, blk ? point(blk.end + 1, blk.root) : afterPoint);
      },
      { save: false }
    );
    focusSelection(hostEditor);
  }
  void (
    body?.view.reveal(afterPoint) ??
    scrollEditorIntoView(hostEditor, afterPoint)
  );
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
          const def =
            sel && findAbove(editor, isFootnoteDefinitionNode, sel.anchor);
          const ref = def ? extractNodeRef(def.node) : '';
          return !!ref && footnoteFocusReference(editor, { ref });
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

function subscribeFootnoteLabel(hostEditor: Editor, onChange: () => void) {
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
    (onChange: () => void) =>
      numeric !== null || !hostEditor
        ? NOOP_SUBSCRIBE()
        : subscribeFootnoteLabel(hostEditor, onChange),
    [hostEditor, numeric]
  );
  const getSnapshot = useCallback(() => {
    if (numeric !== null) return numeric;
    if (!ref || !hostEditor) return ref;
    try {
      const state = getPluginStore(
        hostEditor,
        CoreFootnotePlugin
      ).get() as Partial<FootnotePluginState>;
      return (
        footnoteLabel(
          hostEditor,
          { ref },
          {
            numbering: state?.numbering ?? 'document',
            numberingFormat: state?.numberingFormat ?? 'decimal',
          }
        ) ?? ref
      );
    } catch {
      return ref;
    }
  }, [hostEditor, numeric, ref]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
