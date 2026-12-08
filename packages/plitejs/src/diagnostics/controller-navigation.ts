import { isDocumentView } from '../core/document-view-read';
import {
  type Decoration,
  type DecorationRefresh,
  type Descendant,
  type Editor,
  ElementApi,
  type NodeEntry,
  type NodeKey,
  type NodeTextRangeView,
  type Path,
  PathApi,
  type Range,
  RangeApi,
} from '../index';
import {
  type BlockEntry,
  type BlockItem,
  type DiagnosticsControllerContext,
  NO_DIAGNOSTICS,
} from './controller-context';
import type { ControllerRunner } from './controller-runner';
import { flattenBlockDiagnosticDecorations } from './decorations';
import {
  type BlockProjection,
  crossesVoid,
  locatePointInBlock,
  projectBlock,
  rangeFromProjection,
} from './projection';
import { resolveDiagnosticTarget } from './resolve';
import { type Diagnostic, SEVERITY_RANK } from './types';

export const createControllerNavigation = (
  ctx: DiagnosticsControllerContext,
  runner: ControllerRunner
) => {
  const walkDiagnostics = (
    view: NodeTextRangeView,
    nodes: readonly Descendant[],
    parentPath: Path
  ): readonly Diagnostic[] => {
    const out: Diagnostic[] = [];

    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];

      if (!ElementApi.isElement(node)) continue;

      const kind = ctx.kindOf(view, node);

      if (kind === 'other') continue;

      if (kind === 'container') {
        let nested = ctx.state.containerDiagnostics.get(node);

        if (!nested) {
          nested = walkDiagnostics(view, node.children, [...parentPath, index]);
          ctx.state.containerDiagnostics.set(node, nested);
        }
        if (nested.length > 0) out.push(...nested);
        continue;
      }

      let entry = ctx.state.byBlock.get(node);

      if (!entry) {
        const path = [...parentPath, index];
        const key = ctx.editor.key(node);

        entry = runner.resolveBlock(view, node, path, key);
      }

      for (const item of entry.items) out.push(item.diagnostic);
    }

    return out;
  };

  const listDiagnostics = (): readonly Diagnostic[] => {
    if (!ctx.state.active) return NO_DIAGNOSTICS;
    if (ctx.state.cachedList.version === ctx.state.stateVersion) {
      return ctx.state.cachedList.diagnostics;
    }

    const rootChildren = ctx.readRootChildren(ctx.editor.read);

    ctx.state.documentChildren = rootChildren;
    const blockList = walkDiagnostics(ctx.editor.read, rootChildren, []);
    const docList: Diagnostic[] = [];

    for (const list of ctx.docDiagnosticsByAnalyzer.values()) {
      docList.push(...list);
    }

    const combined =
      blockList.length === 0 && docList.length === 0
        ? NO_DIAGNOSTICS
        : Object.freeze([...blockList, ...docList]);

    ctx.state.cachedList = {
      diagnostics: combined,
      version: ctx.state.stateVersion,
    };

    return combined;
  };

  const locateBlockDiagnostic = (
    view: NodeTextRangeView,
    getByKey: (nodeKey: NodeKey) => NodeEntry | null,
    id: string,
    exactBlock: boolean
  ): Readonly<{
    diagnostic: Diagnostic;
    entry: BlockEntry;
    item: BlockItem;
    key: NodeKey;
    path: Path;
    range: Range;
  }> | null => {
    const key = ctx.idToBlockKey.get(id);

    if (key === undefined) return null;

    const entry = ctx.entries.get(key);
    const item = entry?.items.find(
      (candidate) => candidate.diagnostic.id === id
    );

    if (!entry || !item) return null;

    const found = getByKey(key);

    if (!found || !ctx.isTextBlock(view, found[0])) return null;
    if (exactBlock && found[0] !== entry.block) return null;

    const projection =
      found[0] === entry.block
        ? entry.projection
        : projectBlock(view, found[0]);

    if (
      item.start < 0 ||
      item.start >= item.end ||
      item.end > projection.text.length ||
      crossesVoid(projection.voidOffsets, item.start, item.end)
    ) {
      return null;
    }

    if (
      item.diagnostic.matchedText !== undefined &&
      projection.text.slice(item.start, item.end) !==
        item.diagnostic.matchedText
    ) {
      return null;
    }

    const range = rangeFromProjection(
      projection,
      found[1],
      item.start,
      item.end
    );

    if (!range) return null;

    return {
      diagnostic: item.diagnostic,
      entry,
      item,
      key,
      path: found[1],
      range,
    };
  };

  const atSelection = (): readonly Diagnostic[] => {
    if (!ctx.state.active || !ctx.rootMatches(ctx.editor)) {
      ctx.state.lastAt = NO_DIAGNOSTICS;

      return NO_DIAGNOSTICS;
    }

    const selection = ctx.editor.read.selection();

    if (
      !selection ||
      !RangeApi.isRange(selection) ||
      (ctx.targetRoot === undefined
        ? selection.focus.root !== undefined && selection.focus.root !== 'main'
        : selection.focus.root !== ctx.targetRoot)
    ) {
      ctx.state.lastAt = NO_DIAGNOSTICS;

      return NO_DIAGNOSTICS;
    }

    const focusBlock = ctx.blockAbove(ctx.editor.read, selection.focus.path);

    if (!focusBlock) {
      ctx.state.lastAt = NO_DIAGNOSTICS;

      return NO_DIAGNOSTICS;
    }

    const [block, blockPath] = focusBlock;
    const entry =
      ctx.state.byBlock.get(block) ??
      runner.resolveBlock(
        ctx.editor.read,
        block,
        blockPath,
        ctx.editor.key(block)
      );
    const location = locatePointInBlock(
      ctx.editor.read,
      block,
      blockPath,
      selection.focus
    );

    if (!location || location.kind !== 'text') {
      ctx.state.lastAt = NO_DIAGNOSTICS;

      return NO_DIAGNOSTICS;
    }

    const { offset } = location;
    const hits = entry.items
      .filter((item) => item.start <= offset && offset <= item.end)
      .map((item) => item.diagnostic)
      .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);

    if (
      hits.length === ctx.state.lastAt.length &&
      hits.every((diag, index) => diag === ctx.state.lastAt[index])
    ) {
      return ctx.state.lastAt;
    }

    ctx.state.lastAt = hits.length === 0 ? NO_DIAGNOSTICS : Object.freeze(hits);

    return ctx.state.lastAt;
  };

  const observeDecorations = (refresh: (input: DecorationRefresh) => void) => {
    ctx.painters.add(refresh);
    if (!ctx.state.active) {
      refresh({ nodeKeys: [] });
    }

    return () => {
      ctx.painters.delete(refresh);
    };
  };

  const readDecorations = (view: Editor, entry: NodeEntry): Decoration[] => {
    const [node, path] = entry;

    if (
      !ctx.state.active ||
      isDocumentView(view) ||
      !ctx.rootMatches(view) ||
      !ctx.isTextBlock(view.read, node) ||
      ctx.readRootChildren(view.read) !== ctx.state.documentChildren
    ) {
      return [];
    }

    const blockEntry = runner.resolveBlock(
      view.read,
      node,
      path,
      view.key(node)
    );

    if (blockEntry.items.length === 0) return [];

    return flattenBlockDiagnosticDecorations(
      blockEntry.projection,
      path,
      blockEntry.items,
      { attributes: ctx.getAttributes }
    );
  };

  const clearDismissals = (): boolean => {
    if (ctx.dismissals.size === 0) return false;
    ctx.releaseDismissals();
    for (const [key, entry] of [...ctx.entries.entries()]) {
      const found = ctx.getNodeEntry(ctx.editor.read, key);

      if (!found || !ctx.isTextBlock(ctx.editor.read, found[0])) continue;
      const next = ctx.compose(
        ctx.editor.read,
        key,
        entry.block,
        found[1],
        entry.projection,
        entry.local,
        entry
      );

      ctx.setEntry(key, next);
    }
    ctx.bump();
    ctx.paint('all');

    return true;
  };

  const dismiss = (id: string): boolean => {
    if (isDocumentView(ctx.editor)) return false;

    const located = locateBlockDiagnostic(
      ctx.editor.read,
      (key) => ctx.getNodeEntry(ctx.editor.read, key),
      id,
      true
    );

    if (!located) return false;

    const anchor = ctx.editor.anchor(located.range, {
      association: 'inward',
      deletion: 'drop',
      ...(ctx.targetRoot !== undefined ? { root: ctx.targetRoot } : {}),
    });

    ctx.dismissals.add({
      anchor,
      ...(located.diagnostic.code !== undefined
        ? { code: located.diagnostic.code }
        : {}),
      message: located.diagnostic.message,
      owner: located.diagnostic.owner,
      text:
        located.diagnostic.matchedText ??
        located.entry.text.slice(located.item.start, located.item.end),
    });

    const next = ctx.compose(
      ctx.editor.read,
      located.key,
      located.entry.block,
      located.path,
      located.entry.projection,
      located.entry.local,
      located.entry
    );

    ctx.setEntry(located.key, next);
    ctx.bump();
    ctx.paint([located.key]);

    return true;
  };

  const moveInTx = (view: Editor, tx: any, delta: -1 | 1): boolean => {
    if (!ctx.state.active || !ctx.rootMatches(view)) return false;

    const stops: Array<
      Readonly<{
        end: number;
        path: Path;
        projection: BlockProjection;
        start: number;
      }>
    > = [];
    const pushStop = (
      path: Path,
      projection: BlockProjection,
      start: number,
      end: number
    ) => {
      const prev = stops.at(-1);

      if (
        prev &&
        prev.start === start &&
        prev.end === end &&
        PathApi.equals(prev.path, path)
      ) {
        return;
      }
      stops.push({ end, path, projection, start });
    };

    const walk = (nodes: readonly Descendant[], parent: Path) => {
      nodes.forEach((node, index) => {
        const path = [...parent, index];

        if (!ElementApi.isElement(node)) return;
        const kind = ctx.kindOf(tx, node);

        if (kind === 'container') {
          walk(node.children, path);

          return;
        }
        if (kind !== 'text-block') return;

        const cached = ctx.state.byBlock.get(node);

        if (cached) {
          for (const item of cached.items) {
            pushStop(path, cached.projection, item.start, item.end);
          }

          return;
        }

        const projection = projectBlock(tx, node);
        const blockKey = tx.key(node);
        const { local } = ctx.runBlockAnalyzers(
          projection,
          node,
          blockKey,
          path,
          true
        );
        const hits = ctx.hitsOf(
          tx,
          blockKey,
          node,
          path,
          projection.text,
          local,
          false
        );

        for (const hit of hits) {
          pushStop(path, projection, hit.start, hit.end);
        }
      });
    };

    walk(ctx.readRootChildren(tx), []);
    if (stops.length === 0) return false;

    const selection = tx.selection();
    let currentStartPath: Path | null = null;
    let currentStartOffset = -1;
    let currentEndOffset = -1;
    let hasCurrentSelection = false;

    if (
      selection &&
      RangeApi.isRange(selection) &&
      (ctx.targetRoot === undefined
        ? selection.focus.root === undefined || selection.focus.root === 'main'
        : selection.focus.root === ctx.targetRoot)
    ) {
      const [startEdge, endEdge] = RangeApi.edges(selection);
      const startAbove = ctx.blockAbove(tx, startEdge.path);
      const endAbove = ctx.blockAbove(tx, endEdge.path);

      if (startAbove) {
        const startLoc = locatePointInBlock(
          tx,
          startAbove[0],
          startAbove[1],
          startEdge
        );

        if (startLoc) {
          currentStartPath = startAbove[1];
          currentStartOffset =
            startLoc.kind === 'text' ? startLoc.offset : startLoc.start;
          hasCurrentSelection = true;

          if (endAbove && PathApi.equals(startAbove[1], endAbove[1])) {
            const endLoc = locatePointInBlock(
              tx,
              endAbove[0],
              endAbove[1],
              endEdge
            );

            currentEndOffset =
              endLoc?.kind === 'text'
                ? endLoc.offset
                : endLoc?.kind === 'void'
                  ? endLoc.end
                  : currentStartOffset;
          } else {
            currentEndOffset = Number.POSITIVE_INFINITY;
          }
        }
      }
    }

    let target = stops[delta > 0 ? 0 : stops.length - 1];

    if (hasCurrentSelection && currentStartPath) {
      if (delta > 0) {
        const next = stops.find((stop) => {
          const cmp = PathApi.compare(stop.path, currentStartPath);

          if (cmp !== 0) return cmp > 0;
          if (stop.start !== currentStartOffset) {
            return stop.start > currentStartOffset;
          }

          return stop.end > currentEndOffset;
        });

        if (next) target = next;
      } else {
        for (let i = stops.length - 1; i >= 0; i -= 1) {
          const stop = stops[i];
          const cmp = PathApi.compare(stop.path, currentStartPath);

          if (
            cmp < 0 ||
            (cmp === 0 &&
              (stop.start < currentStartOffset ||
                (stop.start === currentStartOffset &&
                  stop.end < currentEndOffset)))
          ) {
            target = stop;
            break;
          }
        }
      }
    }

    const range = rangeFromProjection(
      target.projection,
      target.path,
      target.start,
      target.end
    );

    if (!range) return false;
    tx.selection.set(range);

    return true;
  };

  const range = (id: string): Range | null => {
    const located = locateBlockDiagnostic(
      ctx.editor.read,
      (key) => ctx.getNodeEntry(ctx.editor.read, key),
      id,
      true
    );

    if (located) return located.range;

    const diag = ctx.diagnosticStore.get(id);

    if (!diag) return null;
    const resolved = resolveDiagnosticTarget(ctx.editor.read, diag);

    return resolved.kind === 'range' ? resolved.range : null;
  };

  const selectInTx = (view: Editor, tx: any, id: string): boolean => {
    if (!ctx.rootMatches(view)) return false;

    const located = locateBlockDiagnostic(
      tx,
      (key) => ctx.getNodeEntry(tx, key),
      id,
      true
    );

    if (located) {
      tx.selection.set(located.range);

      return true;
    }

    const diag = ctx.diagnosticStore.get(id);

    if (!diag) return false;

    const resolved = resolveDiagnosticTarget(tx, diag);

    if (resolved.kind !== 'range') return false;
    tx.selection.set(resolved.range);

    return true;
  };

  return {
    atSelection,
    clearDismissals,
    dismiss,
    listDiagnostics,
    locateBlockDiagnostic,
    moveInTx,
    observeDecorations,
    range,
    readDecorations,
    selectInTx,
  };
};
