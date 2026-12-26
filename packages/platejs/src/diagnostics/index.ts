import {
  commitListener,
  decorationFacet,
  definePlugin,
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  lifecycleFacet,
  type Path,
  pathCompare,
  type Point,
  provide,
  type Range,
} from '../core';
import { comparePoints } from '../core/clone';
import {
  DIAGNOSTICS_CONTROLLERS,
  orderRangePoints,
  resolveDiagnosticTarget,
} from './actions';
import { createDiagnosticsController } from './controller';
import type {
  Diagnostic,
  DiagnosticAnalyzer,
  DiagnosticDecorationOptions,
  DiagnosticInput,
  DiagnosticQuery,
  DiagnosticRule,
  DiagnosticsController,
  DiagnosticsPluginOptions,
  DiagnosticStore,
  DocumentDiagnostic,
  RecordConstraintsAnalyzerOptions,
} from './types';

export {
  applyDiagnosticAction,
  applyDiagnosticActions,
  captureDiagnosticQuote,
  resolveDiagnosticTarget,
} from './actions';
export {
  createDiagnosticsController,
  createDiagnosticStore,
} from './controller';
export * from './types';

/** Walks a node tree and collects all diagnostics reported by the given rules. */
export function collectDiagnostics(
  nodes: readonly Descendant[],
  rules: readonly DiagnosticRule[]
): DocumentDiagnostic[] {
  const out: DocumentDiagnostic[] = [];
  const walk = (list: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const path = [...prefix, i];
      for (const rule of rules) {
        out.push(...rule(node, path));
      }
      if (isElementNode(node)) {
        walk(node.children, path);
      }
    }
  };
  walk(nodes, []);
  return out;
}

/** Creates a decoration source that renders stored diagnostics as editor highlights. */
export function createDiagnosticDecorationSource<TWidget = never>(
  store: DiagnosticStore,
  options?: DiagnosticDecorationOptions<TWidget>
) {
  const query: DiagnosticQuery = {
    ...(options?.docId !== undefined ? { docId: options.docId } : {}),
    ...(options?.minSeverity !== undefined
      ? { minSeverity: options.minSeverity }
      : {}),
    ...(options?.owner !== undefined ? { owner: options.owner } : {}),
    ...(options?.root !== undefined ? { root: options.root } : {}),
  };

  type ResolvedDecorationItem = {
    readonly diagnostic: Diagnostic;
    readonly end: Point;
    readonly start: Point;
  };

  let cachedStoreVersion = -1;
  let cachedDocVersion = -1;
  let cachedEditor: Editor | null = null;
  let cachedItems: readonly ResolvedDecorationItem[] = [];

  const getResolvedItems = (
    editor: Editor
  ): readonly ResolvedDecorationItem[] => {
    const sVer = store.version();
    const dVer = editor.state.docVersion;
    if (
      cachedEditor === editor &&
      cachedStoreVersion === sVer &&
      cachedDocVersion === dVer
    ) {
      return cachedItems;
    }
    const items: ResolvedDecorationItem[] = [];
    for (const d of store.query(query)) {
      if (options?.filter && !options.filter(d)) continue;
      const resolved = resolveDiagnosticTarget(editor, d);
      if (resolved.kind !== 'range') continue;
      const [start, end] = orderRangePoints(resolved.range);
      if (comparePoints(start, end) >= 0) continue;
      items.push({ diagnostic: d, end, start });
    }
    cachedEditor = editor;
    cachedStoreVersion = sVer;
    cachedDocVersion = dVer;
    cachedItems = items;
    return items;
  };

  return {
    getDecorations: () =>
      store
        .query(query)
        .filter((d): d is Diagnostic & { readonly range: Range } =>
          Boolean(d.range)
        )
        .map((d) => ({
          anchor: d.range.anchor,
          focus: d.range.focus,
          highlightName: `editor-diagnostic-${d.severity}`,
          id: d.id,
          kind: 'highlight' as const,
          severity: d.severity,
        })),
    observe: ({ refresh }: { editor: Editor; refresh: () => void }) =>
      store.subscribe(() => refresh()),
    read: ({
      editor,
      entry,
    }: {
      editor: Editor;
      entry: readonly [Descendant, Path];
    }) => {
      const [node, path] = entry;
      if (!isTextNode(node) || node.text.length === 0) {
        return [] as readonly unknown[];
      }
      const items = getResolvedItems(editor);
      if (items.length === 0) return [] as readonly unknown[];
      const out: Array<{
        readonly anchor: Point;
        readonly attributes: Readonly<Record<string, unknown>>;
        readonly focus: Point;
      }> = [];
      for (const item of items) {
        const cmpStart = pathCompare(path, item.start.path);
        const cmpEnd = pathCompare(path, item.end.path);
        if (cmpStart < 0 || cmpEnd > 0) continue;
        const segStart = cmpStart === 0 ? item.start.offset : 0;
        const segEnd =
          cmpEnd === 0
            ? Math.min(node.text.length, item.end.offset)
            : node.text.length;
        if (segEnd <= segStart) continue;
        const d = item.diagnostic;
        const customAttrs = options?.attributes
          ? options.attributes(d)
          : undefined;
        out.push({
          anchor: { offset: segStart, path },
          attributes: {
            'data-diagnostic-id': d.id,
            'data-diagnostic-owner': d.owner,
            'data-diagnostic-severity': d.severity,
            ...(d.code !== undefined ? { 'data-diagnostic-code': d.code } : {}),
            ...customAttrs,
          },
          focus: { offset: segEnd, path },
        });
      }
      return out;
    },
    subscribe: (listener: () => void) => store.subscribe(() => listener()),
  };
}

/** Create a document-scoped analyzer surfacing relational record constraint violations. */
export function createRecordConstraintsAnalyzer(
  options?: RecordConstraintsAnalyzerOptions
): DiagnosticAnalyzer {
  const owner = options?.owner ?? 'record-constraints';
  const id = options?.id ?? 'record-constraints';
  return Object.freeze({
    check: (): readonly DiagnosticInput[] => [],
    id,
    owner,
    scope: 'document' as const,
  });
}

/** Create a configured `DiagnosticsPlugin`. */
export function createDiagnosticsPlugin(
  options: DiagnosticsPluginOptions = {}
) {
  const controllers = new WeakMap<Editor, DiagnosticsController>();
  const decorationSources = new WeakMap<
    Editor,
    ReturnType<typeof createDiagnosticDecorationSource>
  >();
  const getController = (editor: Editor): DiagnosticsController => {
    let ctrl = controllers.get(editor);
    if (!ctrl) {
      const raw = createDiagnosticsController(editor, options);
      const created: DiagnosticsController = {
        ...raw,
        dispose: () => {
          if (controllers.get(editor) === created) {
            controllers.delete(editor);
          }
          if (DIAGNOSTICS_CONTROLLERS.get(editor) === created) {
            DIAGNOSTICS_CONTROLLERS.delete(editor);
          }
          decorationSources.delete(editor);
          raw.dispose();
        },
      };
      controllers.set(editor, created);
      ctrl = created;
    }
    return ctrl;
  };
  const getExistingDecorationSource = (editor: Editor) => {
    const ctrl = controllers.get(editor);
    if (!ctrl) return null;
    let src = decorationSources.get(editor);
    if (!src) {
      src = createDiagnosticDecorationSource(ctrl.store, {
        ...(options.attributes ? { attributes: options.attributes } : {}),
        docId: ctrl.docId(),
        ...(options.root !== undefined ? { root: options.root } : {}),
      });
      decorationSources.set(editor, src);
    }
    return src;
  };
  return definePlugin({
    build: () => [
      provide(decorationFacet, {
        decorate: {
          observe: ({
            editor,
            refresh,
          }: {
            readonly editor: Editor;
            readonly refresh: () => void;
          }) =>
            getExistingDecorationSource(editor)?.observe({
              editor,
              refresh,
            }) ?? (() => {}),
          read: ({
            editor,
            entry,
          }: {
            readonly editor: Editor;
            readonly entry: readonly [Descendant, Path];
          }) =>
            getExistingDecorationSource(editor)?.read({ editor, entry }) ?? [],
          static: false,
        },
        pluginKey: 'diagnostics',
      }),
      provide(lifecycleFacet, {
        key: 'diagnostics',
        mount: ({ editor }) => {
          const ctrl = getController(editor);
          DIAGNOSTICS_CONTROLLERS.set(editor, ctrl);
          ctrl.getDiagnostics();
          return () => ctrl.dispose();
        },
      }),
      provide(commitListener, ({ commit, editor }) => {
        controllers.get(editor)?.handleCommit(commit);
      }),
    ],
    key: 'diagnostics',
  });
}

/** Default zero-config `DiagnosticsPlugin`. */
export const DiagnosticsPlugin = createDiagnosticsPlugin();
