import {
  decorationFacet,
  definePlugin,
  draw,
  type Editor,
  isElementNode,
  lifecycleFacet,
  type NodeJSON,
  type Point,
  provide,
  span,
  type Span,
} from '../../core';
import {
  comparePoints,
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
  DiagnosticPath,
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
  nodes: readonly NodeJSON[],
  rules: readonly DiagnosticRule[]
): DocumentDiagnostic[] {
  const out: DocumentDiagnostic[] = [];
  const walk = (list: readonly NodeJSON[], prefix: DiagnosticPath) => {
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
    const dVer = editor.state.version;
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
    decorate: (editor: Editor) =>
      getResolvedItems(editor).map((item) => {
        const d = item.diagnostic;
        const customAttrs = options?.attributes
          ? options.attributes(d)
          : undefined;
        const attrs: Record<string, string | undefined> = {
          'data-diagnostic-id': d.id,
          'data-diagnostic-owner': d.owner,
          'data-diagnostic-severity': d.severity,
          ...(d.code !== undefined ? { 'data-diagnostic-code': d.code } : {}),
        };
        if (customAttrs) {
          for (const [k, v] of Object.entries(customAttrs)) {
            if (typeof v === 'string' || typeof v === 'number') {
              attrs[k] = String(v);
            }
          }
        }
        return {
          kind: 'mark' as const,
          range: span(item.start.pos, item.end.pos, item.start.root),
          spec: draw({ attrs, tag: 'span' }),
        };
      }),
    getDecorations: () =>
      store
        .query(query)
        .filter((d): d is Diagnostic & { readonly range: Span } =>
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
        decorate: ({ editor }) =>
          getExistingDecorationSource(editor)?.decorate(editor) ?? [],
        observe: ({ editor, refresh }) =>
          getExistingDecorationSource(editor)?.observe({ editor, refresh }) ??
          (() => {}),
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
        onCommit: ({ editor, receipt }) => {
          controllers.get(editor)?.handleCommit(receipt);
        },
      }),
    ],
    key: 'diagnostics',
  });
}

/** Default zero-config `DiagnosticsPlugin`. */
export const DiagnosticsPlugin = createDiagnosticsPlugin();
