import {
  decorationFacet,
  type DecorationSource,
  definePlugin,
  type Editor,
  ends,
  isElementNode,
  lifecycleFacet,
  type NodeJSON,
  provide,
} from '../../core';
import { hostOf } from '../../core/reader';
import { DIAGNOSTICS_CONTROLLERS, resolveDiagnosticTarget } from './actions';
import { createDiagnosticsController } from './controller';
import { given, showFindings } from './shared';
import type {
  DiagnosticAnalyzer,
  DiagnosticDecorationOptions,
  DiagnosticPath,
  DiagnosticRule,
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
export * from './lint';
export * from './types';

/** Walks a node tree and collects all diagnostics reported by the given rules. */
export function collectDiagnostics(
  nodes: readonly NodeJSON[],
  rules: readonly DiagnosticRule[],
  within: DiagnosticPath = []
): DocumentDiagnostic[] {
  return nodes.flatMap((node, index) => {
    const path = [...within, index];
    return [
      ...rules.flatMap((rule) => rule(node, path)),
      ...(isElementNode(node)
        ? collectDiagnostics(node.children, rules, path)
        : []),
    ];
  });
}

/** The diagnostics of a store that have text in an editor. */
const findingsIn = <TWidget>(
  editor: Editor,
  store: DiagnosticStore,
  options: DiagnosticDecorationOptions<TWidget> = {}
) => {
  const { docId, filter, minSeverity, owner, root } = options;
  return store.query({ docId, minSeverity, owner, root }).flatMap((each) => {
    if (filter && !filter(each)) return [];
    const resolved = resolveDiagnosticTarget(editor, each);
    if (resolved.kind !== 'range') return [];
    const { from, to } = ends(resolved.range);
    if (from === to) return [];
    return { id: each.id, range: resolved.range, severity: each.severity };
  });
};

/** Creates a decoration source that colors the text of stored diagnostics. */
export const createDiagnosticDecorationSource = <TWidget = never>(
  store: DiagnosticStore,
  options?: DiagnosticDecorationOptions<TWidget>
): DecorationSource =>
  showFindings({
    pluginKey: options?.id ?? 'diagnostics',
    read: (editor) => findingsIn(editor, store, options),
    subscribe: (_, listener) => store.subscribe(listener),
    versionOf: store.version,
  });

/** Create a document-scoped analyzer surfacing relational record constraint violations. */
export const createRecordConstraintsAnalyzer = (
  options?: RecordConstraintsAnalyzerOptions
): DiagnosticAnalyzer =>
  Object.freeze({
    check: () => [],
    id: options?.id ?? 'record-constraints',
    owner: options?.owner ?? 'record-constraints',
    scope: 'document' as const,
  });

/** Create a configured `DiagnosticsPlugin`. */
export const createDiagnosticsPlugin = (
  options: DiagnosticsPluginOptions = {}
) =>
  definePlugin({
    build: () => [
      provide(
        decorationFacet,
        showFindings({
          pluginKey: 'diagnostics',
          read: (editor) => {
            const controller = DIAGNOSTICS_CONTROLLERS.get(
              hostOf(editor).stores
            );
            if (!controller) return [];
            const { root } = options;
            const docId = controller.docId();
            return findingsIn(editor, controller.store, given({ docId, root }));
          },
          subscribe: (editor, listener) =>
            DIAGNOSTICS_CONTROLLERS.get(hostOf(editor).stores)?.store.subscribe(
              listener
            ),
          versionOf: (editor) =>
            DIAGNOSTICS_CONTROLLERS.get(hostOf(editor).stores)?.store.version(),
        })
      ),
      provide(lifecycleFacet, {
        key: 'diagnostics',
        mount: ({ editor }) => {
          const controller = createDiagnosticsController(editor, options);
          DIAGNOSTICS_CONTROLLERS.set(hostOf(editor).stores, controller);
          controller.getDiagnostics();
          return () => controller.dispose();
        },
        onCommit: ({ editor, receipt }) =>
          DIAGNOSTICS_CONTROLLERS.get(hostOf(editor).stores)?.handleCommit(
            receipt
          ),
      }),
    ],
    key: 'diagnostics',
  });

/** Default zero-config `DiagnosticsPlugin`. */
export const DiagnosticsPlugin = createDiagnosticsPlugin();
