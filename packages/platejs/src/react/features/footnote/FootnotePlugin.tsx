'use client';

import * as React from 'react';

import { ElementApi, TextApi } from '../../../core';
import { isEditorLensView, MAIN_ROOT_KEY, type NodeKey } from '../../../facade';
import {
  BaseFootnoteDefinitionPlugin,
  BaseFootnotePlugin,
  createPageFootnotesLens,
  formatFootnoteOrdinal,
} from '../../../features/footnote/lib';
import { getFootnoteTarget } from '../../../features/footnote/lib/internal/getFootnoteTarget';
import {
  clearPendingPagedFootnoteFocus,
  getPagedFootnoteHostEditor,
  getPagedFootnoteOrdinals,
  getPendingPagedFootnoteFocus,
  getProjectedFootnoteTarget,
  isPagedFootnoteHostActive,
  type PagedFootnoteRenderContext,
  paginationFootnotesRenderer,
  registerPagedFootnoteHostLink,
  registerProjectedFootnoteTargets,
  setPendingPagedFootnoteFocus,
  subscribePagedFootnoteOrdinals,
} from '../../../internal/plugin/pagedFootnotes.internal';
import {
  type Editor,
  EditorContent,
  EditorRoot,
  NavigationFeedbackPlugin,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useModelEditor,
  usePluginStore,
} from '../../core';

const FootnoteHostContext = React.createContext<Editor | null>(null);

/** Return the enclosing paginated host editor when inside a projected page-bottom footnote band, or the current editor otherwise. */
export function useFootnoteHostEditor(): Editor {
  const editor = useEditor();

  return (
    React.useContext(FootnoteHostContext) ?? getPagedFootnoteHostEditor(editor)
  );
}

/**
 * Return the derived display label for a footnote `ref`, subscribing to
 * document changes, `BaseFootnotePlugin` store changes (`numbering` and
 * `numberingFormat`), and live per-page pagination ordinals in `'page'` mode.
 */
export function useFootnoteLabel({ ref }: { ref: string }): string {
  const hostEditor = useFootnoteHostEditor();
  const modelEditor = useModelEditor();
  const documentEditor = isEditorLensView(hostEditor)
    ? modelEditor
    : hostEditor;

  const numbering = usePluginStore(
    documentEditor,
    BaseFootnotePlugin,
    (state) => state.numbering
  );
  const numberingFormat = usePluginStore(
    documentEditor,
    BaseFootnotePlugin,
    (state) => state.numberingFormat
  );

  const subscribeOrdinals = React.useCallback(
    (listener: () => void) =>
      numbering === 'page'
        ? subscribePagedFootnoteOrdinals(hostEditor, listener)
        : () => {},
    [hostEditor, numbering]
  );

  const pagedOrdinals = React.useSyncExternalStore(
    subscribeOrdinals,
    () => (numbering === 'page' ? getPagedFootnoteOrdinals(hostEditor) : null),
    () => null
  );

  return useEditorSelector(
    documentEditor,
    (current) => {
      if (!ref) return '';
      if (numbering === 'literal') return ref;

      if (numbering === 'page' && pagedOrdinals !== null) {
        const canonicalDef = current
          .plugin(BaseFootnotePlugin)
          .read.definition({ ref });

        if (canonicalDef && canonicalDef[1].length === 1) {
          const defKey = current.key(canonicalDef[1]);
          const pageOrdinal = defKey ? pagedOrdinals.get(defKey) : undefined;

          if (pageOrdinal !== undefined) {
            return formatFootnoteOrdinal(pageOrdinal, numberingFormat);
          }
        }

        return ref;
      }

      return current.plugin(BaseFootnotePlugin).read.label({ ref }) ?? ref;
    },
    { dependsOn: ['document', 'state'] }
  );
}

/** Resolve the visible DOM element for a footnote node key, preferring a projected page-bottom band when active. */
export function resolveFootnoteTargetDOMNode(
  editor: Editor,
  key: string
): HTMLElement | null {
  const hostEditor = getPagedFootnoteHostEditor(editor);
  const projected = getProjectedFootnoteTarget<Editor>(hostEditor, key);
  const nodeKey = key as NodeKey;

  if (projected) {
    return projected.lensEditor.api.dom.resolveDOMNode(nodeKey);
  }

  return hostEditor.api.dom.resolveDOMNode(nodeKey);
}

type IntraDefinitionSelection = Readonly<{
  anchorOffset: number;
  anchorTail: readonly number[];
  focusOffset: number;
  focusTail: readonly number[];
}>;

const resolveHostSelectionInDefinition = (
  hostEditor: Editor,
  definitionKey: string
): IntraDefinitionSelection | null => {
  const hostEditable = hostEditor.api.dom.editable();
  const activeEl = hostEditable?.ownerDocument.activeElement;

  if (!hostEditable || !activeEl || !hostEditable.contains(activeEl)) {
    return null;
  }

  const selection = hostEditor.read.selection();

  if (!selection) return null;

  const anchorTop = selection.anchor.path[0];
  const focusTop = selection.focus.path[0];

  if (anchorTop === undefined || anchorTop !== focusTop) return null;

  const topKey = hostEditor.read((state) => state.key([anchorTop]));

  if (topKey !== definitionKey) return null;

  return {
    anchorOffset: selection.anchor.offset,
    anchorTail: selection.anchor.path.slice(1),
    focusOffset: selection.focus.offset,
    focusTail: selection.focus.path.slice(1),
  };
};

const focusProjectedDefinition = (
  lensEditor: Editor,
  ref: string,
  definitionKey: string,
  readOnly: boolean,
  containerEl: HTMLElement | null,
  preservedSelection: IntraDefinitionSelection | null = null
): boolean => {
  if (!lensEditor.api.dom.root()) return false;

  const entry = lensEditor.plugin(BaseFootnotePlugin).read.definition({ ref });

  if (!entry) return false;

  if (!readOnly) {
    const lensTopIndex = entry[1][0];
    let selected = false;

    if (preservedSelection && lensTopIndex !== undefined) {
      const anchorPath = [lensTopIndex, ...preservedSelection.anchorTail];
      const focusPath = [lensTopIndex, ...preservedSelection.focusTail];

      selected = lensEditor.read((state) => {
        const anchorNode = state.nodes.get(anchorPath)?.[0];
        const focusNode = state.nodes.get(focusPath)?.[0];

        return (
          TextApi.isText(anchorNode) &&
          preservedSelection.anchorOffset <= anchorNode.text.length &&
          TextApi.isText(focusNode) &&
          preservedSelection.focusOffset <= focusNode.text.length
        );
      });

      if (selected) {
        lensEditor.update((tx) => {
          tx.selection.set({
            anchor: {
              offset: preservedSelection.anchorOffset,
              path: anchorPath,
            },
            focus: {
              offset: preservedSelection.focusOffset,
              path: focusPath,
            },
          });
        });
      }
    }

    if (
      !selected &&
      !lensEditor.update((tx) =>
        tx.plugin(BaseFootnotePlugin).selectDefinition({ ref })
      )
    ) {
      return false;
    }
  }

  const target = lensEditor.read((state) =>
    getFootnoteTarget(state, entry[1], 'definition')
  );

  if (!target) return false;

  if (!readOnly) {
    lensEditor.api.dom.focus();
  }

  const definitionNodeKey = definitionKey as NodeKey;
  const domNode =
    lensEditor.api.dom.resolveDOMNode(definitionNodeKey) ?? containerEl;

  if (domNode && typeof domNode.scrollIntoView === 'function') {
    domNode.scrollIntoView({ block: 'nearest' });
  } else {
    lensEditor.api.dom.scrollIntoView(target.point);
  }

  const navigation = lensEditor.plugin(NavigationFeedbackPlugin);

  if (navigation.installed) {
    navigation.api.flashTarget({ key: definitionNodeKey });
  }

  return true;
};

type PagedFootnoteEntry = Readonly<{
  blockIndex: number;
  definitionKey: string;
  ref: string;
}>;

const samePagedEntries = (
  left: readonly PagedFootnoteEntry[],
  right: readonly PagedFootnoteEntry[]
): boolean => {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (
      left[i].blockIndex !== right[i].blockIndex ||
      left[i].definitionKey !== right[i].definitionKey ||
      left[i].ref !== right[i].ref
    ) {
      return false;
    }
  }

  return true;
};

function PagedFootnoteRun({
  containerRef,
  editorClassName,
  entries,
  hostEditor,
  hostRoot,
  modelEditor,
  pageIndex,
  readOnly,
  runIndex,
}: Readonly<{
  containerRef: React.RefObject<HTMLDivElement | null>;
  editorClassName?: string;
  entries: readonly PagedFootnoteEntry[];
  hostEditor: Editor;
  hostRoot: string;
  modelEditor: Editor;
  pageIndex: number;
  readOnly: boolean;
  runIndex: number;
}>) {
  const refsKey = entries.map((entry) => entry.ref).join('\0');
  const lens = React.useMemo(
    () =>
      createPageFootnotesLens(refsKey ? refsKey.split('\0') : [], {
        name: `footnote:page:${pageIndex}:${runIndex}:${refsKey}`,
        readOnly,
        root: hostRoot,
      }),
    [hostRoot, pageIndex, readOnly, refsKey, runIndex]
  );

  return (
    <EditorRoot editor={modelEditor} lens={lens} readOnly={readOnly}>
      <EditorContent
        aria-label={`Page ${pageIndex + 1} footnotes`}
        className={editorClassName}
        data-slot="page-footnotes-editor"
        readOnly={readOnly}
        root={hostRoot === MAIN_ROOT_KEY ? undefined : hostRoot}
        style={editorClassName ? undefined : { outline: 'none' }}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      />
      {/* Render after EditorContent so lensEditor.api.dom.root() is mounted before the bridge layout effect hands off focus. */}
      <PagedFootnoteLensBridge
        containerRef={containerRef}
        entries={entries}
        hostEditor={hostEditor}
        readOnly={readOnly}
      />
    </EditorRoot>
  );
}

function PagedFootnoteLensBridge({
  containerRef,
  entries,
  hostEditor,
  readOnly,
}: Readonly<{
  containerRef: React.RefObject<HTMLDivElement | null>;
  entries: readonly PagedFootnoteEntry[];
  hostEditor: Editor;
  readOnly: boolean;
}>) {
  const lensEditor = useEditor();
  const entriesSignature = entries
    .map((entry) => `${entry.definitionKey}:${entry.ref}`)
    .join('\0');

  React.useLayoutEffect(() => {
    const definitionKeys = entries.map((entry) => entry.definitionKey);
    const refByKey = new Map(
      entries.map((entry) => [entry.definitionKey, entry.ref] as const)
    );
    const keySet = new Set(definitionKeys);

    const unlinkHost = registerPagedFootnoteHostLink(lensEditor, hostEditor);
    const unregisterTargets = registerProjectedFootnoteTargets(
      hostEditor,
      lensEditor,
      definitionKeys,
      containerRef.current
    );

    const handoffHostSelectionIfNeeded = () => {
      if (readOnly) return;
      const hostEditable = hostEditor.api.dom.editable();
      const activeEl = hostEditable?.ownerDocument.activeElement;

      if (!hostEditable || !activeEl || !hostEditable.contains(activeEl)) {
        return;
      }

      const selection = hostEditor.read.selection();

      if (!selection) return;

      const topIndex = selection.anchor.path[0];

      if (topIndex === undefined) return;

      const topKey = hostEditor.read((state) => state.key([topIndex]));

      if (!topKey || !keySet.has(topKey)) return;

      const ref = refByKey.get(topKey);

      if (!ref) return;

      focusProjectedDefinition(
        lensEditor,
        ref,
        topKey,
        false,
        containerRef.current,
        selection.focus.path[0] === topIndex
          ? {
              anchorOffset: selection.anchor.offset,
              anchorTail: selection.anchor.path.slice(1),
              focusOffset: selection.focus.offset,
              focusTail: selection.focus.path.slice(1),
            }
          : null
      );
    };

    const pending = getPendingPagedFootnoteFocus(hostEditor, keySet);

    if (pending) {
      if (
        focusProjectedDefinition(
          lensEditor,
          pending.ref,
          pending.definitionKey,
          pending.readOnly,
          containerRef.current,
          resolveHostSelectionInDefinition(hostEditor, pending.definitionKey)
        )
      ) {
        clearPendingPagedFootnoteFocus(hostEditor, pending);
      }
    } else {
      handoffHostSelectionIfNeeded();
    }

    const unsubCommit = hostEditor.subscribeCommit(({ changed }) => {
      if (!changed.has('selection') && !changed.has('document')) return;
      handoffHostSelectionIfNeeded();
    });

    return () => {
      unsubCommit();
      unregisterTargets();
      unlinkHost();
    };
  }, [
    containerRef,
    entries,
    entriesSignature,
    hostEditor,
    lensEditor,
    readOnly,
  ]);

  return null;
}

/** Props for `PagedFootnotesBand`, the live page-bottom footnote band rendered above each page footer. */
export type PagedFootnotesBandProps = PagedFootnoteRenderContext &
  Readonly<{
    className?: string;
    dividerClassName?: string;
    editorClassName?: string;
  }>;

/**
 * Live page-bottom footnote band projecting one paginated page's cited
 * `footnoteDefinition` blocks via a writable `EditorLens` without changing
 * the stored document schema.
 */
export function PagedFootnotesBand({
  className,
  dividerClassName,
  editorClassName,
  footnotes,
  pageIndex,
}: PagedFootnotesBandProps) {
  const hostEditor = useEditor();
  const modelEditor = useModelEditor();
  const readOnly = useEditorReadOnly();
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  const hostRoot = useEditorSelector(
    hostEditor,
    (current) => current.read((state) => state.view.root()) ?? MAIN_ROOT_KEY,
    { dependsOn: ['state'] }
  );
  const definitionType = hostEditor.plugin(BaseFootnoteDefinitionPlugin).schema
    .type;

  const entries = useEditorSelector(
    hostEditor,
    (current): readonly PagedFootnoteEntry[] => {
      const resolved: PagedFootnoteEntry[] = [];
      const seen = new Set<string>();

      current.read((state) => {
        for (const item of footnotes) {
          if (seen.has(item.id)) continue;
          const path = state.nodes.path(item.id as NodeKey);
          const node = path ? state.nodes.get(path)?.[0] : undefined;

          if (
            !path ||
            path.length !== 1 ||
            !node ||
            !ElementApi.isElement(node) ||
            node.type !== definitionType ||
            typeof node.ref !== 'string' ||
            node.ref.trim().length === 0
          ) {
            continue;
          }
          seen.add(item.id);
          resolved.push({
            blockIndex: path[0],
            definitionKey: item.id,
            ref: node.ref,
          });
        }
      });

      return resolved;
    },
    { dependsOn: ['document'], equalityFn: samePagedEntries }
  );

  const runs = React.useMemo<
    ReadonlyArray<readonly PagedFootnoteEntry[]>
  >(() => {
    const grouped: PagedFootnoteEntry[][] = [];

    for (const entry of entries) {
      const current = grouped.at(-1);
      const prev = current?.at(-1);

      if (current && prev && entry.blockIndex > prev.blockIndex) {
        current.push(entry);
      } else {
        grouped.push([entry]);
      }
    }

    return grouped;
  }, [entries]);

  React.useEffect(() => {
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

      // native-override: Escape exits projected footnote band back to the body citation
      event.preventDefault();
      event.stopPropagation();

      const activeRef = entries.find((entry) => {
        const projected = getProjectedFootnoteTarget<Editor>(
          hostEditor,
          entry.definitionKey
        );
        const sel = projected?.lensEditor.read.selection();
        const topIndex = sel?.anchor.path[0];
        const block =
          topIndex !== undefined
            ? projected?.lensEditor.read.nodes.get([topIndex])?.[0]
            : undefined;

        return (
          block &&
          ElementApi.isElement(block) &&
          block.type === definitionType &&
          block.ref === entry.ref
        );
      })?.ref;

      if (
        !activeRef ||
        !hostEditor
          .plugin(FootnotePlugin)
          .api.focusReference({ ref: activeRef })
      ) {
        hostEditor.api.dom.focus();
      }
    };

    el.addEventListener('keydown', handleKeyDown);
    return () => {
      el.removeEventListener('keydown', handleKeyDown);
    };
  }, [definitionType, entries, hostEditor]);

  if (entries.length === 0) return null;

  return (
    <aside
      aria-label={`Page ${pageIndex + 1} footnotes`}
      className={className}
      data-page-index={pageIndex}
      data-slot="page-footnotes"
      ref={containerRef}
      style={
        className
          ? undefined
          : {
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              width: '100%',
            }
      }
    >
      <div
        aria-hidden="true"
        className={dividerClassName}
        data-slot="page-footnotes-divider"
        style={
          dividerClassName
            ? undefined
            : {
                borderTop: '1px solid var(--border, rgba(0, 0, 0, 0.16))',
                marginBottom: 6,
                marginTop: 5,
                maxWidth: 160,
                width: '33%',
              }
        }
      />
      <FootnoteHostContext value={hostEditor}>
        {runs.map((runEntries, runIndex) => (
          <PagedFootnoteRun
            key={runEntries.map((entry) => entry.definitionKey).join('\0')}
            containerRef={containerRef}
            editorClassName={editorClassName}
            entries={runEntries}
            hostEditor={hostEditor}
            hostRoot={hostRoot}
            modelEditor={modelEditor}
            pageIndex={pageIndex}
            readOnly={readOnly}
            runIndex={runIndex}
          />
        ))}
      </FootnoteHostContext>
    </aside>
  );
}

const renderDefaultPagedFootnotes = (props: PagedFootnoteRenderContext) => (
  <PagedFootnotesBand {...props} />
);

export const FootnoteDefinitionPlugin = toReactPlugin(
  BaseFootnoteDefinitionPlugin
);

const FootnotePluginBase = toReactPlugin(BaseFootnotePlugin, {
  dependencies: [FootnoteDefinitionPlugin],
}).extend({
  api: ({ editor }) => {
    const jump = (
      targetEditor: Editor,
      readOnly: boolean,
      target: ReturnType<typeof getFootnoteTarget>
    ) => {
      if (!target) return false;

      if (!readOnly) targetEditor.api.dom.focus();
      targetEditor.api.dom.scrollIntoView(target.point);
      const key = targetEditor.key(target.targetPath);
      const navigation = targetEditor.plugin(NavigationFeedbackPlugin);
      if (key && navigation.installed) navigation.api.flashTarget({ key });
      return true;
    };
    const readTarget = (
      targetEditor: Editor,
      kind: 'definition' | 'reference',
      ref: string,
      index = 0
    ) => {
      const { read } = targetEditor.plugin(BaseFootnotePlugin);
      const entry =
        kind === 'definition'
          ? read.definition({ ref })
          : read.references({ ref })[index];

      return targetEditor.read((state) =>
        getFootnoteTarget(state, entry?.[1], kind)
      );
    };

    return {
      focusDefinition: ({ ref }: { ref: string }) => {
        const hostEditor = getPagedFootnoteHostEditor(editor);

        if (!hostEditor.api.dom.root()) return false;
        const readOnly = hostEditor.read.view.isReadOnly();
        const { read } = hostEditor.plugin(BaseFootnotePlugin);
        const entry = read.definition({ ref });
        const defKey = entry ? hostEditor.key(entry[1]) : null;

        if (defKey) {
          const projected = getProjectedFootnoteTarget<Editor>(
            hostEditor,
            defKey
          );

          if (projected) {
            return focusProjectedDefinition(
              projected.lensEditor,
              ref,
              defKey,
              readOnly,
              projected.containerEl
            );
          }

          if (
            isPagedFootnoteHostActive(hostEditor) &&
            read.references({ ref }).length > 0
          ) {
            setPendingPagedFootnoteFocus(hostEditor, {
              definitionKey: defKey,
              readOnly,
              ref,
            });
            if (!readOnly) {
              hostEditor.update((tx) =>
                tx.plugin(BaseFootnotePlugin).selectDefinition({ ref })
              );
            }

            return true;
          }
        }

        if (
          !readOnly &&
          !hostEditor.update((tx) =>
            tx.plugin(BaseFootnotePlugin).selectDefinition({ ref })
          )
        ) {
          return false;
        }

        return jump(
          hostEditor,
          readOnly,
          readTarget(hostEditor, 'definition', ref)
        );
      },
      focusReference: ({ ref, index = 0 }: { ref: string; index?: number }) => {
        const hostEditor = getPagedFootnoteHostEditor(editor);

        if (!hostEditor.api.dom.root()) return false;
        const readOnly = hostEditor.read.view.isReadOnly();
        if (
          !readOnly &&
          !hostEditor.update((tx) =>
            tx.plugin(BaseFootnotePlugin).selectReference({ index, ref })
          )
        ) {
          return false;
        }

        return jump(
          hostEditor,
          readOnly,
          readTarget(hostEditor, 'reference', ref, index)
        );
      },
    };
  },
  contributions: [paginationFootnotesRenderer.of(renderDefaultPagedFootnotes)],
});

export const FootnotePlugin = FootnotePluginBase.extend({
  shortcuts: {
    exitDefinition: {
      handler: ({ editor }): boolean => {
        if (editor.read.view.isReadOnly()) return false;
        if (
          isEditorLensView(editor) ||
          getPagedFootnoteHostEditor(editor) !== editor
        ) {
          return false;
        }

        const selection = editor.read.selection();

        if (!selection) return false;

        const definitionType = editor.plugin(BaseFootnoteDefinitionPlugin)
          .schema.type;
        const definitionEntry = editor.read.nodes.above({
          at: selection.anchor,
          match: (node) =>
            ElementApi.isElement(node) && node.type === definitionType,
        });

        if (!definitionEntry) return false;

        const [definitionNode] = definitionEntry;
        const ref =
          ElementApi.isElement(definitionNode) &&
          typeof definitionNode.ref === 'string'
            ? definitionNode.ref
            : undefined;

        return Boolean(
          ref && editor.plugin(FootnotePluginBase).api.focusReference({ ref })
        );
      },
      keys: 'escape',
      priority: -10,
    },
    insert: {
      handler: ({ editor }): boolean => {
        if (editor.read.view.isReadOnly()) return false;

        if (
          isEditorLensView(editor) ||
          getPagedFootnoteHostEditor(editor) !== editor
        ) {
          return false;
        }
        if (!editor.read.selection()) return false;

        const nextRef = editor.plugin(BaseFootnotePlugin).read.nextRef();
        editor.update((tx) => {
          tx.plugin(BaseFootnotePlugin).insert({
            focusDefinition: false,
            ref: nextRef,
          });
        });

        if (
          !editor.plugin(BaseFootnotePlugin).read.definition({ ref: nextRef })
        ) {
          return false;
        }

        editor.plugin(FootnotePluginBase).api.focusDefinition({ ref: nextRef });
        return true;
      },
      keys: ['mod+alt+keyf', 'mod+alt+f'],
    },
  },
});
