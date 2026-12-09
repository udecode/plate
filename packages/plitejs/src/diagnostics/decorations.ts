import { isDocumentView } from '../core/document-view-read';
import {
  type Decoration,
  type DecorationAttributes,
  type DecorationSource,
  type Editor,
  ElementApi,
  type NodeDecorationAttributes,
  type Path,
  RangeApi,
  type RootKey,
} from '../index';
import {
  type BlockProjection,
  computeBlockKind,
  crossesVoid,
  locatePointInBlock,
  projectBlock,
} from './projection';
import { resolveDiagnosticTarget } from './resolve';
import { getDiagnosticStoreExtras } from './store';
import {
  type Diagnostic,
  type DiagnosticDecorationOptions,
  type DiagnosticStore,
  SEVERITY_RANK,
} from './types';

export type FlattenableDiagnosticSpan = Readonly<{
  diagnostic: Diagnostic;
  end: number;
  start: number;
}>;

export const defaultDiagnosticAttributes = (
  diagnostic: Diagnostic
): DecorationAttributes => ({
  'data-diagnostic-owner': diagnostic.owner,
  'data-diagnostic-severity': diagnostic.severity,
  ...(diagnostic.code !== undefined
    ? { 'data-diagnostic-code': diagnostic.code }
    : {}),
});

const toNodeAttributes = (
  attributes: DecorationAttributes
): NodeDecorationAttributes => {
  const { className: _className, ...rest } = attributes;

  return rest;
};

export const flattenBlockDiagnosticDecorations = <TWidget = never>(
  projection: BlockProjection,
  blockPath: Path,
  spans: readonly FlattenableDiagnosticSpan[],
  options?: Readonly<{
    attributes?: (diagnostic: Diagnostic) => DecorationAttributes;
    keyPrefix?: string;
  }>
): Array<Decoration<TWidget>> => {
  const decorations: Array<Decoration<TWidget>> = [];

  if (spans.length === 0) return decorations;

  const getAttributes = options?.attributes ?? defaultDiagnosticAttributes;
  const keyPrefix = options?.keyPrefix ? `${options.keyPrefix}:` : '';

  for (
    let leafIndex = 0;
    leafIndex < projection.leaves.length;
    leafIndex += 1
  ) {
    const leaf = projection.leaves[leafIndex];
    const covering: Array<
      Readonly<{
        diagnostic: Diagnostic;
        end: number;
        order: number;
        start: number;
      }>
    > = [];

    for (let order = 0; order < spans.length; order += 1) {
      const span = spans[order];
      const from = Math.max(span.start, leaf.start);
      const to = Math.min(span.end, leaf.end);

      if (from < to) {
        covering.push({
          diagnostic: span.diagnostic,
          end: to,
          order,
          start: from,
        });
      }
    }

    if (covering.length === 0) continue;

    const leafPath = [...blockPath, ...leaf.relativePath];

    if (covering.length === 1) {
      const [single] = covering;

      decorations.push({
        attributes: getAttributes(single.diagnostic),
        key: `${keyPrefix}${single.diagnostic.id}:${leafIndex}:0`,
        kind: 'mark',
        range: {
          anchor: { offset: single.start - leaf.start, path: leafPath },
          focus: { offset: single.end - leaf.start, path: leafPath },
        },
      });
      continue;
    }

    const pointSet = new Set<number>();

    for (const span of covering) {
      pointSet.add(span.start);
      pointSet.add(span.end);
    }

    const points = [...pointSet].sort((a, b) => a - b);
    const merged: Array<{
      end: number;
      start: number;
      winner: Diagnostic;
    }> = [];

    for (let i = 0; i < points.length - 1; i += 1) {
      const segStart = points[i];
      const segEnd = points[i + 1];
      let winner: (typeof covering)[number] | null = null;

      for (const span of covering) {
        if (span.start > segStart || span.end < segEnd) continue;
        if (
          !winner ||
          SEVERITY_RANK[span.diagnostic.severity] >
            SEVERITY_RANK[winner.diagnostic.severity] ||
          (SEVERITY_RANK[span.diagnostic.severity] ===
            SEVERITY_RANK[winner.diagnostic.severity] &&
            span.order < winner.order)
        ) {
          winner = span;
        }
      }

      if (!winner) continue;

      const prev = merged.at(-1);

      if (prev && prev.winner === winner.diagnostic && prev.end === segStart) {
        prev.end = segEnd;
      } else {
        merged.push({
          end: segEnd,
          start: segStart,
          winner: winner.diagnostic,
        });
      }
    }

    for (let segIndex = 0; segIndex < merged.length; segIndex += 1) {
      const seg = merged[segIndex];

      decorations.push({
        attributes: getAttributes(seg.winner),
        key: `${keyPrefix}${seg.winner.id}:${leafIndex}:${segIndex}`,
        kind: 'mark',
        range: {
          anchor: { offset: seg.start - leaf.start, path: leafPath },
          focus: { offset: seg.end - leaf.start, path: leafPath },
        },
      });
    }
  }

  return decorations;
};

const matchesDecorationOptions = <TWidget>(
  diag: Diagnostic,
  options: DiagnosticDecorationOptions<TWidget> | undefined
): boolean => {
  if (!options) return true;

  if (options.owner !== undefined) {
    if (typeof options.owner === 'string') {
      if (diag.owner !== options.owner) return false;
    } else if (!options.owner.includes(diag.owner)) {
      return false;
    }
  }

  if (
    options.minSeverity !== undefined &&
    SEVERITY_RANK[diag.severity] < SEVERITY_RANK[options.minSeverity]
  ) {
    return false;
  }

  if (options.root !== undefined) {
    const diagRoot =
      diag.target.kind === 'record'
        ? undefined
        : diag.target.kind === 'quote'
          ? diag.target.anchor.root
          : diag.target.root;

    if (diagRoot !== options.root) return false;
  }

  if (options.filter && !options.filter(diag)) return false;

  return true;
};

/** Create a severity-flattened `DecorationSource` that projects diagnostics from a `DiagnosticStore` onto an editor. */
export const createDiagnosticDecorationSource = <
  TEditor extends Editor = Editor,
  TWidget = never,
>(
  store: DiagnosticStore,
  options?: DiagnosticDecorationOptions<TWidget>
): DecorationSource<TEditor, TWidget> => {
  const sourceId = options?.id ?? 'diagnostics';
  const getAttributes = options?.attributes ?? defaultDiagnosticAttributes;
  const extras = getDiagnosticStoreExtras(store);
  const targetRoot: RootKey | undefined = options?.root;

  return Object.freeze({
    id: sourceId,
    observe: ({ editor, refresh }) => {
      const docId = options?.docId ?? editor.id;

      return store.subscribe((change) => {
        if (change.docIds.length > 0 && !change.docIds.includes(docId)) return;
        refresh({ nodeKeys: change.nodeKeys });
      });
    },
    read: ({ editor, entry: [node, path] }) => {
      if (isDocumentView(editor)) return [];
      if (!ElementApi.isElement(node)) return [];

      const viewRoot = editor.read.view.root();

      if (
        targetRoot === undefined
          ? viewRoot !== undefined
          : viewRoot !== targetRoot
      ) {
        return [];
      }

      const docId = options?.docId ?? editor.id;
      const nodeKey = editor.key(node);
      const blockDiagnostics = extras
        ? extras.getBlockDiagnostics(docId, nodeKey)
        : store.query({ blockKey: nodeKey, docId });

      const elementId = (node as Readonly<{ id?: unknown }>).id;
      const idDiagnostics =
        typeof elementId === 'string' && elementId.length > 0 && extras
          ? extras.getBlockIdDiagnostics(docId, elementId)
          : [];

      const seen = new Set<string>();
      const candidates: Diagnostic[] = [];

      for (const diag of blockDiagnostics) {
        if (!seen.has(diag.id)) {
          seen.add(diag.id);
          candidates.push(diag);
        }
      }
      for (const diag of idDiagnostics) {
        if (!seen.has(diag.id)) {
          seen.add(diag.id);
          candidates.push(diag);
        }
      }

      if (candidates.length === 0) return [];

      const decorations: Array<Decoration<TWidget>> = [];
      const isText = computeBlockKind(editor.read, node) === 'text-block';
      let projection: BlockProjection | null = null;
      const spans: FlattenableDiagnosticSpan[] = [];

      for (const diag of candidates) {
        if (!matchesDecorationOptions(diag, options)) continue;

        if (diag.target.kind === 'node') {
          const checked = extras?.getCheckedBlock(diag.id);

          if (checked !== undefined && checked !== node) continue;
          decorations.push({
            at: path,
            attributes: toNodeAttributes(getAttributes(diag)),
            key: `${sourceId}:node:${diag.id}`,
            kind: 'node',
            ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          });
          if (options?.renderWidget) {
            const widget = options.renderWidget(diag, {
              blockKey: nodeKey,
              kind: 'node',
              path,
              ...(targetRoot !== undefined ? { root: targetRoot } : {}),
              status: 'exact',
              verifiedLive: true,
            });

            if (widget !== null && widget !== undefined) {
              decorations.push({
                at: path,
                block: true,
                key: `${sourceId}:widget:${diag.id}`,
                kind: 'widget',
                render: () => widget,
                ...(targetRoot !== undefined ? { root: targetRoot } : {}),
                side: 1,
                value: diag,
              });
            }
          }
          continue;
        }

        if (!isText) continue;
        projection ??= projectBlock(editor.read, node);

        if (diag.target.kind === 'block-text') {
          const checked = extras?.getCheckedBlock(diag.id);

          if (checked !== undefined && checked !== node) continue;
          const { end, start } = diag.target;

          if (
            start >= 0 &&
            start < end &&
            end <= projection.text.length &&
            !crossesVoid(projection.voidOffsets, start, end) &&
            (diag.matchedText === undefined ||
              projection.text.slice(start, end) === diag.matchedText)
          ) {
            spans.push({ diagnostic: diag, end, start });
            if (options?.renderWidget) {
              const resolved = resolveDiagnosticTarget(editor.read, diag);

              if (resolved.kind === 'range') {
                const [, endPoint] = RangeApi.edges(resolved.range);
                const widget = options.renderWidget(diag, resolved);

                if (widget !== null && widget !== undefined) {
                  decorations.push({
                    at: endPoint,
                    block: false,
                    key: `${sourceId}:widget:${diag.id}`,
                    kind: 'widget',
                    render: () => widget,
                    side: 1,
                    value: diag,
                  });
                }
              }
            }
          }
          continue;
        }

        if (diag.target.kind === 'quote' || diag.target.kind === 'range') {
          const resolved = resolveDiagnosticTarget(editor.read, diag);

          if (resolved.kind !== 'range') continue;
          const [startEdge, endEdge] = RangeApi.edges(resolved.range);
          const startLoc = locatePointInBlock(
            editor.read,
            node,
            path,
            startEdge
          );
          const endLoc = locatePointInBlock(editor.read, node, path, endEdge);

          if (
            startLoc?.kind === 'text' &&
            endLoc?.kind === 'text' &&
            startLoc.offset < endLoc.offset &&
            !crossesVoid(projection.voidOffsets, startLoc.offset, endLoc.offset)
          ) {
            spans.push({
              diagnostic: diag,
              end: endLoc.offset,
              start: startLoc.offset,
            });
          }
        }
      }

      if (projection && spans.length > 0) {
        decorations.push(
          ...flattenBlockDiagnosticDecorations<TWidget>(
            projection,
            path,
            spans,
            { attributes: getAttributes, keyPrefix: sourceId }
          )
        );
      }

      return decorations;
    },
  });
};
