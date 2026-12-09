'use client';

import * as React from 'react';

import { ElementApi } from '../../../core';
import { isEditorLensView, MAIN_ROOT_KEY, type NodeKey } from '../../../facade';
import {
  BaseFootnoteDefinitionPlugin,
  BaseFootnotePlugin,
  createPageFootnotesLens,
} from '../../../features/footnote/lib';
import { getFootnoteTarget } from '../../../features/footnote/lib/internal/getFootnoteTarget';
import {
  consumePendingPagedFootnoteFocus,
  getPagedFootnoteHostEditor,
  getProjectedFootnoteTarget,
  isPagedFootnoteHostActive,
  type PagedFootnoteRenderContext,
  paginationFootnotesRenderer,
  registerPagedFootnoteHostLink,
  registerProjectedFootnoteTargets,
  setPendingPagedFootnoteFocus,
} from '../../../internal/plugin/pagedFootnotes.internal';
import {
  type Editor,
  EditorContent,
  EditorRoot,
  NavigationFeedbackPlugin,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useModelEditor,
} from '../../core';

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

const focusProjectedDefinition = (
  lensEditor: Editor,
  ref: string,
  definitionKey: string,
  readOnly: boolean,
  containerEl: HTMLElement | null
): boolean => {
  if (!lensEditor.api.dom.root()) return false;

  if (
    !readOnly &&
    !lensEditor.update((tx) =>
      tx.plugin(BaseFootnotePlugin).selectDefinition({ ref })
    )
  ) {
    return false;
  }

  const entry = lensEditor.plugin(BaseFootnotePlugin).read.definition({ ref });
  const target = lensEditor.read((state) =>
    getFootnoteTarget(state, entry?.[1], 'definition')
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
  definitionKey: string;
  ref: string;
}>;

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
        containerRef.current
      );
    };

    const pending = consumePendingPagedFootnoteFocus(hostEditor, keySet);

    if (pending) {
      focusProjectedDefinition(
        lensEditor,
        pending.ref,
        pending.definitionKey,
        pending.readOnly,
        containerRef.current
      );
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

  const hostRoot =
    hostEditor.read((state) => state.view.root()) ?? MAIN_ROOT_KEY;
  const definitionType = hostEditor.plugin(BaseFootnoteDefinitionPlugin).schema
    .type;

  const entries = React.useMemo<readonly PagedFootnoteEntry[]>(() => {
    const resolved: PagedFootnoteEntry[] = [];
    const seen = new Set<string>();

    hostEditor.read((state) => {
      for (const item of footnotes) {
        if (seen.has(item.id)) continue;
        const path = state.nodes.path(item.id as NodeKey);
        const node = path ? state.nodes.get(path)?.[0] : undefined;

        if (
          !node ||
          !ElementApi.isElement(node) ||
          node.type !== definitionType ||
          typeof node.ref !== 'string' ||
          node.ref.trim().length === 0
        ) {
          continue;
        }
        seen.add(item.id);
        resolved.push({ definitionKey: item.id, ref: node.ref });
      }
    });

    return resolved;
  }, [definitionType, footnotes, hostEditor]);

  const refsKey = entries.map((entry) => entry.ref).join('\0');
  const lens = React.useMemo(
    () =>
      createPageFootnotesLens(refsKey ? refsKey.split('\0') : [], {
        name: `footnote:page:${pageIndex}:${refsKey}`,
        readOnly,
        root: hostRoot,
      }),
    [hostRoot, pageIndex, readOnly, refsKey]
  );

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
        <EditorRoot editor={modelEditor} lens={lens} readOnly={readOnly}>
          <PagedFootnoteLensBridge
            containerRef={containerRef}
            entries={entries}
            hostEditor={hostEditor}
            readOnly={readOnly}
          />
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
        </EditorRoot>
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
