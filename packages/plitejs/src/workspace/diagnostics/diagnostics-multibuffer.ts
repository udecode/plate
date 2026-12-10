import { isDocumentView } from '../../core/document-view-read';
import {
  defaultDiagnosticAttributes,
  flattenBlockDiagnosticDecorations,
  getDiagnosticStoreExtras,
  resolveDiagnosticTarget,
  SEVERITY_RANK,
  type Diagnostic,
  type DiagnosticStore,
  type FlattenableDiagnosticSpan,
} from '../../diagnostics/internal-bridge';
import {
  computeBlockKind,
  crossesVoid,
  locatePointInBlock,
  projectBlock,
} from '../../diagnostics/projection';
import {
  type Decoration,
  type DecorationAttributes,
  type DecorationSource,
  type Editor,
  ElementApi,
  type NodeDecorationAttributes,
  type NodeKey,
  type Path,
  PathApi,
  type Range,
  RangeApi,
} from '../../index';
import type { MultiBuffer } from '../multibuffer/multibuffer';
import type { DocId } from '../types';
import { getMultiBufferWorkspace } from '../workspace-host';

/** Options for `createMultiBufferDiagnosticDecorationSource`, including owner/severity filters and optional composite widget rendering. */
export type MultiBufferDiagnosticDecorationOptions<TWidget = never> = Readonly<{
  attributes?: (diagnostic: Diagnostic) => DecorationAttributes;
  filter?: (diagnostic: Diagnostic) => boolean;
  id?: string;
  minSeverity?: Diagnostic['severity'];
  owner?: string | readonly string[];
  renderWidget?: (
    diagnostic: Diagnostic,
    compositeRange: Range | null,
    compositePath: Path
  ) => TWidget | null | undefined;
}>;

/** Composite excerpt location (`docId`, `excerptId`, and mapped `range` or `path`) returned by `locateMultiBufferDiagnostic`. */
export type MultiBufferDiagnosticLocation = Readonly<{
  docId: DocId;
  excerptId: string;
  path?: Path;
  range?: Range;
}>;

const toNodeAttributes = (
  attributes: DecorationAttributes
): NodeDecorationAttributes => {
  const { className: _className, ...rest } = attributes;

  return rest;
};

const matchesMultiBufferOptions = <TWidget>(
  diag: Diagnostic,
  options: MultiBufferDiagnosticDecorationOptions<TWidget> | undefined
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
  if (options.filter && !options.filter(diag)) return false;

  return true;
};

/** Create a `DecorationSource` that projects workspace diagnostics from a `DiagnosticStore` onto a composite `MultiBuffer` editor. */
export const createMultiBufferDiagnosticDecorationSource = <
  TCompositeEditor extends Editor = Editor,
  TWidget = never,
>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  store: DiagnosticStore,
  options?: MultiBufferDiagnosticDecorationOptions<TWidget>
): DecorationSource<TCompositeEditor, TWidget> => {
  const sourceId = options?.id ?? 'workspace-multibuffer-diagnostics';
  const getAttributes = options?.attributes ?? defaultDiagnosticAttributes;
  const extras = getDiagnosticStoreExtras(store);
  const workspace = getMultiBufferWorkspace(multiBuffer);

  const compositeNodeKeysForDocs = (
    docIds: readonly string[]
  ): 'all' | readonly NodeKey[] => {
    const compositeChildren = multiBuffer.editor.read.children();
    const keys: NodeKey[] = [];

    for (const excerpt of multiBuffer.excerpts()) {
      if (excerpt.status !== 'ready' || excerpt.blockCount === 0) continue;
      if (docIds.length > 0 && !docIds.includes(excerpt.docId)) continue;
      for (
        let idx = excerpt.startBlockIndex;
        idx < excerpt.endBlockIndex;
        idx += 1
      ) {
        const block = compositeChildren[idx];

        if (block && ElementApi.isElement(block)) {
          keys.push(multiBuffer.editor.key(block));
        }
      }
    }

    return keys.length > 0 ? keys : 'all';
  };

  return Object.freeze({
    id: sourceId,
    observe: ({ refresh }) => {
      const offStore = store.subscribe((change) => {
        if (change.nodeKeys === 'all' || change.docIds.length === 0) {
          refresh({ nodeKeys: 'all' });

          return;
        }
        refresh({ nodeKeys: compositeNodeKeysForDocs(change.docIds) });
      });
      const offMb = multiBuffer.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      });

      return () => {
        offStore();
        offMb();
      };
    },
    read: ({ editor: view, entry: [node, path] }) => {
      if (isDocumentView(view)) return [];
      if (path.length !== 1 || !ElementApi.isElement(node)) return [];

      const blockIndex = path[0];
      const loc = multiBuffer.locateBlock(blockIndex);

      if (!loc) return [];

      const sourceEditor = workspace
        ?.doc(loc.docId)
        .editor() as unknown as Editor | null;

      const byBlockId =
        loc.sourceBlockId && extras
          ? extras.getBlockIdDiagnostics(loc.docId, loc.sourceBlockId)
          : [];
      const candidates: Diagnostic[] =
        byBlockId.length > 0
          ? [...byBlockId]
          : [...store.query({ docId: loc.docId })];

      if (candidates.length === 0) return [];

      const decorations: Array<Decoration<TWidget>> = [];
      const isText = computeBlockKind(view.read, node) === 'text-block';
      let compositeProjection: ReturnType<typeof projectBlock> | null = null;
      const spans: FlattenableDiagnosticSpan[] = [];

      for (const diag of candidates) {
        if (!matchesMultiBufferOptions(diag, options)) continue;

        if (diag.target.kind === 'node') {
          const matchesThisBlock =
            (diag.target.nodeId !== undefined &&
              loc.sourceBlockId !== null &&
              diag.target.nodeId === loc.sourceBlockId) ||
            (diag.target.path !== undefined &&
              PathApi.equals(diag.target.path, loc.sourcePath));

          if (!matchesThisBlock) continue;

          decorations.push({
            at: path,
            attributes: toNodeAttributes(getAttributes(diag)),
            key: `${sourceId}:node:${loc.excerpt.id}:${diag.id}`,
            kind: 'node',
          });
          if (options?.renderWidget) {
            const widget = options.renderWidget(diag, null, path);

            if (widget !== null && widget !== undefined) {
              decorations.push({
                at: path,
                block: true,
                key: `${sourceId}:widget:${loc.excerpt.id}:${diag.id}`,
                kind: 'widget',
                render: () => widget,
                side: 1,
                value: diag,
              });
            }
          }
          continue;
        }

        if (!isText) continue;
        compositeProjection ??= projectBlock(view.read, node);

        if (diag.target.kind === 'block-text') {
          // Match by durable sourceBlockId when available, or via live sourceEditor path.
          let belongsToBlock =
            diag.target.blockId !== undefined &&
            loc.sourceBlockId !== null &&
            diag.target.blockId === loc.sourceBlockId;

          if (!belongsToBlock && sourceEditor) {
            const found = sourceEditor.read.nodes.get(diag.target.blockKey);

            if (found && PathApi.equals(found[1], loc.sourcePath)) {
              belongsToBlock = true;
            }
          }

          if (!belongsToBlock) continue;

          const { end, start } = diag.target;

          if (
            start >= 0 &&
            start < end &&
            end <= compositeProjection.text.length &&
            !crossesVoid(compositeProjection.voidOffsets, start, end) &&
            (diag.matchedText === undefined ||
              compositeProjection.text.slice(start, end) === diag.matchedText)
          ) {
            spans.push({ diagnostic: diag, end, start });
          }
          continue;
        }

        if (
          (diag.target.kind === 'range' || diag.target.kind === 'quote') &&
          sourceEditor
        ) {
          const resolved = resolveDiagnosticTarget(sourceEditor.read, diag);

          if (resolved.kind !== 'range') continue;
          const [srcStart, srcEnd] = RangeApi.edges(resolved.range);
          const compStart = multiBuffer.toCompositePoint(
            loc.excerpt.id,
            srcStart
          );
          const compEnd = multiBuffer.toCompositePoint(loc.excerpt.id, srcEnd);

          // Clip/skip if either endpoint lies outside this excerpt or spans hidden blocks.
          if (!compStart || !compEnd) continue;
          if (
            compStart.path[0] !== blockIndex ||
            compEnd.path[0] !== blockIndex
          ) {
            continue;
          }

          const startLoc = locatePointInBlock(view.read, node, path, compStart);
          const endLoc = locatePointInBlock(view.read, node, path, compEnd);

          if (
            startLoc?.kind === 'text' &&
            endLoc?.kind === 'text' &&
            startLoc.offset < endLoc.offset &&
            !crossesVoid(
              compositeProjection.voidOffsets,
              startLoc.offset,
              endLoc.offset
            )
          ) {
            spans.push({
              diagnostic: diag,
              end: endLoc.offset,
              start: startLoc.offset,
            });
          }
        }
      }

      if (compositeProjection && spans.length > 0) {
        decorations.push(
          ...flattenBlockDiagnosticDecorations<TWidget>(
            compositeProjection,
            path,
            spans,
            {
              attributes: getAttributes,
              keyPrefix: `${sourceId}:${loc.excerpt.id}`,
            }
          )
        );
      }

      return decorations;
    },
  });
};

/** Map a stored workspace diagnostic to its live composite `range` or `path` inside a `MultiBuffer` excerpt. */
export const locateMultiBufferDiagnostic = <
  TCompositeEditor extends Editor = Editor,
>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  store: DiagnosticStore,
  diagnosticId: string,
  options?: Readonly<{ excerptId?: string }>
): MultiBufferDiagnosticLocation | null => {
  const diag = store.get(diagnosticId);

  if (!diag) return null;

  const workspace = getMultiBufferWorkspace(multiBuffer);
  const sourceEditor = workspace
    ?.doc(diag.docId as DocId)
    .editor() as unknown as Editor | null;

  const excerpts = multiBuffer
    .excerpts()
    .filter(
      (ex) =>
        ex.status === 'ready' &&
        ex.docId === diag.docId &&
        (options?.excerptId === undefined || ex.id === options.excerptId)
    );

  if (excerpts.length === 0) return null;

  for (const excerpt of excerpts) {
    if (diag.target.kind === 'node') {
      const targetId = diag.target.nodeId;
      const compIdx =
        targetId !== undefined
          ? multiBuffer.toCompositeBlockIndex(excerpt.id, targetId)
          : diag.target.path && diag.target.path.length > 0
            ? multiBuffer.toCompositeBlockIndex(excerpt.id, diag.target.path[0])
            : null;

      if (compIdx !== null) {
        return Object.freeze({
          docId: excerpt.docId,
          excerptId: excerpt.id,
          path: [compIdx],
        });
      }
      continue;
    }

    if (sourceEditor) {
      const resolved = resolveDiagnosticTarget(sourceEditor.read, diag);

      if (resolved.kind === 'range') {
        const [startEdge, endEdge] = RangeApi.edges(resolved.range);
        const compStart = multiBuffer.toCompositePoint(excerpt.id, startEdge);
        const compEnd = multiBuffer.toCompositePoint(excerpt.id, endEdge);

        if (compStart && compEnd) {
          return Object.freeze({
            docId: excerpt.docId,
            excerptId: excerpt.id,
            range: { anchor: compStart, focus: compEnd },
          });
        }
      }
    }
  }

  return null;
};
