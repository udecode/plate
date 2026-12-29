import {
  type Descendant,
  type Editor,
  getPluginStore,
  hasPlugin,
  isElementNode,
  type Path,
  type Point,
  type Range,
  rangeEdges,
  rangeIsBackward,
  type SchemaIdentity,
  selectionRoot,
  valueGet,
} from '../../../core';
import {
  PAGE_SETTINGS_FIELD_KEY,
  type PageSettings,
} from '../../../pagination';
import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  isDocxExportContentLoss,
} from '../../internal/diagnostics';
import {
  isCompatibleLevelLabel,
  isListLevels,
  type ListStyleScheme,
  resolveElementListStyle,
  type TableWidthState,
} from '../../internal/listAndTableHelpers.internal';
import { toWordLevelRules, toWordLvlText } from '../../internal/numbering';
import {
  collectPageLayoutStoryRoots,
  hasTopLevelSectionBreakNodes,
  readDocumentPageSettings,
  resolveDocxPageSettingsForNodes,
} from '../../internal/pageLayout';
import {
  type CompiledEditorSchema,
  createDocxView,
  type EditorDocumentValue,
  getCompiledPlateModel,
  getPlateRuntime,
  isDocumentView,
  type NativeAuthoredDocumentCapability,
  partitionErrorFirstDiagnostics,
  projectPlateFormatDocument,
  readAuthoredView,
} from '../../internal/plateAdapter.internal';
import type { DocxSourceLease } from '../../internal/source';
import { collectStoredAuthorIds } from '../../internal/sourceEnvelope';
import type {
  DocxComment,
  DocxCommentAuthor,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxWarningDiagnostic,
} from '../../internal/types';
import { compileDocxAstSync, type PendingCompiledDocx } from './compileAst';
import {
  collectDocxInkPassages,
  type DocxInkPassage,
} from './docxInk.internal';
import type {
  CapturedExportSnapshot,
  CapturedOutputOptions,
  DocxExportFailure,
  DocxExportOptions,
  DocxExportResult,
  ExportCapture,
  ExportCaptureContext,
} from './exportTypes';
import {
  createReviewProjection,
  findTableReviewDiagnostics,
} from './reviewProjection';
import { resolveSourceExport } from './sourcePreservation';

export const failedDocxExport = (
  diagnostic: DocxErrorDiagnostic,
  diagnostics: readonly DocxDiagnostic[] = []
): DocxExportFailure =>
  Object.freeze({
    diagnostics:
      partitionErrorFirstDiagnostics([diagnostic, ...diagnostics]) ??
      Object.freeze([diagnostic]),
    ok: false,
  });

export const rejectedLoss = (
  diagnostics: readonly DocxDiagnostic[],
  lossPolicy: 'allow' | 'reject'
): DocxExportFailure | null => {
  const reject = lossPolicy === 'reject';
  const policyDiags = diagnostics.map((d) =>
    reject && d.severity === 'warning' && isDocxExportContentLoss(d)
      ? (Object.freeze({ ...d, severity: 'error' as const }) as DocxDiagnostic)
      : d
  );
  const partitioned = partitionErrorFirstDiagnostics(policyDiags);
  return partitioned
    ? Object.freeze({ diagnostics: partitioned, ok: false })
    : null;
};

export const namedRootDiagnostics = (
  document: EditorDocumentValue,
  renderedRoots: ReadonlySet<string>
): readonly DocxDiagnostic[] =>
  Object.keys(document.roots ?? {})
    .filter((root) => !renderedRoots.has(root))
    .map((root) => ({
      code: 'lossy-content' as const,
      feature: 'named-root' as const,
      impact: 'lossy' as const,
      message: `Named root ${root} is omitted from DOCX output.`,
      root,
      severity: 'warning' as const,
    }));

const readAuthoredMarks = (node: unknown) =>
  node &&
  typeof node === 'object' &&
  !Array.isArray(node) &&
  Array.isArray((node as Record<string, unknown>).authored)
    ? ((node as Record<string, unknown>).authored as ReadonlyArray<
        Readonly<{ change?: string; kind?: string }>
      >)
    : [];

const collectLeaves = (
  node: unknown,
  path: readonly number[],
  out: Array<Readonly<{ path: readonly number[]; text: string }>>
) => {
  if (!node || typeof node !== 'object') return;
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === 'string') out.push({ path, text: rec.text });
  else if (Array.isArray(rec.children)) {
    rec.children.forEach((child, idx) =>
      collectLeaves(child, [...path, idx], out)
    );
  }
};

const flatOffset = (
  leaves: ReadonlyArray<Readonly<{ path: readonly number[]; text: string }>>,
  relPath: readonly number[],
  offset: number
): number | null => {
  const key = relPath.join(',');
  let acc = 0;
  for (const leaf of leaves) {
    if (leaf.path.join(',') === key) {
      return acc + Math.max(0, Math.min(offset, leaf.text.length));
    }
    acc += leaf.text.length;
  }
  return null;
};

const pointAtFlat = (
  leaves: ReadonlyArray<Readonly<{ path: readonly number[]; text: string }>>,
  blockIdx: number,
  flat: number,
  root: string
): Point | null => {
  let acc = 0;
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    const end = acc + leaf.text.length;
    if (flat <= end || i === leaves.length - 1) {
      return {
        offset: Math.max(0, Math.min(flat - acc, leaf.text.length)),
        path: [blockIdx, ...leaf.path],
        ...(root === 'main' ? {} : { root }),
      };
    }
    acc = end;
  }
  return null;
};

const remapMovedCommentRange = (
  stored: EditorDocumentValue,
  range: Range
): Range | null => {
  const root = selectionRoot(range) ?? 'main';
  const rootChildren =
    root === 'main'
      ? stored.children
      : stored.roots && Object.hasOwn(stored.roots, root)
        ? (stored.roots[root] ?? [])
        : [];
  const blockIdx = range.anchor.path[0];
  if (blockIdx === undefined || blockIdx !== range.focus.path[0]) return null;
  const sourceBlock = rootChildren[blockIdx];
  if (!sourceBlock) return null;

  const delChanges = new Set<string>();
  const walkMarks = (
    node: unknown,
    fn: (m: Readonly<{ change?: string; kind?: string }>) => boolean
  ): boolean => {
    for (const m of readAuthoredMarks(node)) if (fn(m)) return true;
    if (
      node &&
      typeof node === 'object' &&
      Array.isArray((node as Record<string, unknown>).children)
    ) {
      for (const c of (node as Record<string, unknown>).children as unknown[]) {
        if (walkMarks(c, fn)) return true;
      }
    }
    return false;
  };
  walkMarks(sourceBlock, (m) => {
    if (m.kind === 'delete' && typeof m.change === 'string') {
      delChanges.add(m.change);
    }
    return false;
  });
  if (delChanges.size === 0) return null;

  const srcLeaves: Array<Readonly<{ path: readonly number[]; text: string }>> =
    [];
  collectLeaves(sourceBlock, [], srcLeaves);
  const srcText = srcLeaves.map((l) => l.text).join('');
  const [startEdge, endEdge] = rangeEdges(range);
  const startFlat = flatOffset(
    srcLeaves,
    startEdge.path.slice(1),
    startEdge.offset
  );
  const endFlat = flatOffset(srcLeaves, endEdge.path.slice(1), endEdge.offset);
  if (startFlat === null || endFlat === null) return null;
  const selectedText = srcText.slice(startFlat, endFlat);

  for (let idx = 0; idx < rootChildren.length; idx += 1) {
    if (idx === blockIdx) continue;
    const cand = rootChildren[idx];
    if (
      !walkMarks(
        cand,
        (m) =>
          m.kind === 'insert' &&
          typeof m.change === 'string' &&
          delChanges.has(m.change)
      )
    ) {
      continue;
    }
    const candLeaves: Array<
      Readonly<{ path: readonly number[]; text: string }>
    > = [];
    collectLeaves(cand, [], candLeaves);
    const candText = candLeaves.map((l) => l.text).join('');
    let tStart: number;
    let tEnd: number;
    if (
      candText === srcText ||
      (selectedText.length > 0 &&
        candText.slice(startFlat, endFlat) === selectedText)
    ) {
      tStart = startFlat;
      tEnd = endFlat;
    } else if (selectedText.length > 0) {
      const found = candText.indexOf(selectedText);
      if (found === -1) continue;
      tStart = found;
      tEnd = found + selectedText.length;
    } else continue;

    const mappedStart = pointAtFlat(candLeaves, idx, tStart, root);
    const mappedEnd = pointAtFlat(candLeaves, idx, tEnd, root);
    if (mappedStart && mappedEnd) {
      return rangeIsBackward(range)
        ? { anchor: mappedEnd, focus: mappedStart }
        : { anchor: mappedStart, focus: mappedEnd };
    }
  }
  return null;
};

const safeProjectRange = (
  locationMap: ReturnType<
    NativeAuthoredDocumentCapability['projectLocationMap']
  >,
  stored: EditorDocumentValue,
  projection: 'accepted' | 'proposed',
  range: Range
): Range | null => {
  const root = selectionRoot(range) ?? 'main';
  try {
    const mapped = locationMap(root).range(range);
    if (mapped) return mapped;
    if (projection === 'proposed') {
      const moved = remapMovedCommentRange(stored, range);
      if (moved) return locationMap(root).range(moved);
    }
    return null;
  } catch {
    return null;
  }
};

export const captureExportSnapshot = (
  editor: Editor,
  projection: DocxExportOptions['projection']
): CapturedExportSnapshot => {
  const storedEditor =
    !isDocumentView(editor) && readAuthoredView(editor)?.preview !== undefined
      ? createDocxView(editor, { authored: { intent: 'edit' }, readOnly: true })
      : editor;
  const stored = valueGet(storedEditor);
  if (projection === 'review') {
    return Object.freeze({
      diagnostics: Object.freeze([]),
      document: stored,
      stored,
    });
  }
  const projected = projectPlateFormatDocument(editor, stored, projection);
  return Object.freeze({
    diagnostics: projected.diagnostics,
    document: projected.document,
    stored,
  });
};

const getListStyleScheme = (
  editor: Editor,
  detached: boolean
): ListStyleScheme | undefined => {
  const plugin = getPlateRuntime(editor).plugins.list;
  if (!plugin || plugin.enabled === false) return undefined;
  if (!detached && hasPlugin(editor, 'list')) {
    const st = getPluginStore<{ defaultLevelStyles?: ListStyleScheme }>(
      editor,
      'list'
    ).get();
    if (st?.defaultLevelStyles !== undefined) return st.defaultLevelStyles;
  }
  return (
    plugin.initialState as { defaultLevelStyles?: ListStyleScheme } | undefined
  )?.defaultLevelStyles;
};

const getTableWidthState = (
  editor: Editor,
  detached: boolean
): TableWidthState | undefined => {
  const plugin = getPlateRuntime(editor).plugins.table;
  if (!plugin || plugin.enabled === false) return undefined;
  const st =
    !detached && hasPlugin(editor, 'table')
      ? getPluginStore<{
          defaultTableWidth?: number | null;
          minColumnWidth?: number;
        }>(editor, 'table').get()
      : undefined;
  const src = st ?? plugin.initialState;
  return {
    defaultTableWidth:
      typeof src?.defaultTableWidth === 'number' ||
      src?.defaultTableWidth === null
        ? src.defaultTableWidth
        : null,
    minColumnWidth:
      typeof src?.minColumnWidth === 'number' && src.minColumnWidth > 0
        ? src.minColumnWidth
        : 48,
  };
};

const createAuthorResolver = (
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined
) => {
  const cache = new Map<string, string>();
  const idsByName = new Map<string, Set<string>>();
  return {
    diagnostics: (): readonly DocxDiagnostic[] => {
      const out: DocxDiagnostic[] = [];
      for (const [name, ids] of idsByName) {
        if (ids.size > 1) {
          out.push(
            docxLossyContent({
              feature: 'revision-author',
              message: `Multiple tracked-change author IDs (${[...ids].join(', ')}) resolved to the same Word display name "${name}".`,
            })
          );
        }
      }
      return out;
    },
    resolve: (userId: string): string => {
      let resolved = cache.get(userId);
      if (resolved === undefined) {
        const raw = getAuthor?.(userId);
        resolved =
          typeof raw?.name === 'string' && raw.name.trim().length > 0
            ? raw.name.trim()
            : userId;
        cache.set(userId, resolved);
        const ids = idsByName.get(resolved) ?? new Set();
        ids.add(userId);
        idsByName.set(resolved, ids);
      }
      return resolved;
    },
  };
};

const listDiagnostics = (
  document: EditorDocumentValue,
  renderedRoots?: ReadonlySet<string>,
  defaultLevelStyles?: ListStyleScheme
): readonly DocxDiagnostic[] => {
  const diagnostics: DocxDiagnostic[] = [];
  const collectRoot = (nodes: readonly Descendant[], root?: string) => {
    const styles = new Map<string, string>();
    const kinds = new Map<string, string>();
    const rules = new Map<string, string>();
    const firstLevels = new Map<string, unknown>();
    const warn = (
      feature: 'list-marker' | 'list-start' | 'list-structure',
      path: Path,
      message: string
    ) =>
      diagnostics.push({
        code: 'lossy-content',
        feature,
        impact: 'lossy',
        message,
        path,
        ...(root === undefined ? {} : { root }),
        severity: 'warning',
      });

    const visit = (items: readonly Descendant[], parentPath: Path) => {
      items.forEach((node, index) => {
        if (!isElementNode(node)) return;
        const path = [...parentPath, index];
        if (
          node.listType === 'numbered' ||
          node.listType === 'bulleted' ||
          node.listType === 'task'
        ) {
          const listId = typeof node.listId === 'string' ? node.listId : '';
          const indent = typeof node.indent === 'number' ? node.indent : 1;
          const level = `${listId}:${indent}`;
          const numbered = node.listType === 'numbered';
          const levelRules = JSON.stringify(node.listLevels ?? null);

          if (node.listType !== 'bulleted' || typeof node.listId === 'string') {
            const kind = numbered ? 'numbered' : 'unordered';
            const first = kinds.get(level);
            if (first === undefined) kinds.set(level, kind);
            else if (first !== kind) {
              warn(
                'list-structure',
                path,
                `The list item at ${path.join('.')} is not part of its list in Word, because the first item at its list level is ${first}.`
              );
            }
          }
          if (numbered || node.listType === 'task' || listId.length > 0) {
            if (!firstLevels.has(listId)) {
              firstLevels.set(listId, node.listLevels);
            }
            if (!rules.has(listId)) rules.set(listId, levelRules);
            else if (rules.get(listId) !== levelRules) {
              warn(
                'list-structure',
                path,
                `The list item at ${path.join('.')} takes the level rules of its list's first item in Word.`
              );
            }
            if (
              (numbered || node.listType === 'task') &&
              typeof node.listStart === 'number' &&
              node.listStart !==
                (toWordLevelRules(firstLevels.get(listId)).get(indent - 1)
                  ?.start ?? 1)
            ) {
              warn(
                'list-start',
                path,
                `Word keeps no start that applies only when an item opens its level, so the list item at ${path.join('.')} exports its shown number without its listStart.`
              );
            }
          }
          if (numbered || node.listType === 'bulleted') {
            const resolvedStyle =
              resolveElementListStyle(node, defaultLevelStyles) ??
              (numbered ? 'decimal' : 'disc');
            const levelRule = isListLevels(node.listLevels)
              ? node.listLevels[String(Math.max(1, indent))]
              : undefined;
            const explicitStyle =
              typeof node.listStyle === 'string' && node.listStyle.length > 0
                ? node.listStyle
                : undefined;
            const effLabel =
              node.listType === 'bulleted' &&
              explicitStyle === undefined &&
              isCompatibleLevelLabel('bulleted', levelRule?.label)
                ? levelRule.label
                : numbered
                  ? isCompatibleLevelLabel('numbered', levelRule?.label)
                    ? levelRule.label
                    : toWordLvlText(resolvedStyle, Math.max(1, indent) - 1)
                  : '';
            const mKey = `${listId}:${node.listType}:${indent}`;
            const mSig = `${node.listType}:${resolvedStyle}:${effLabel}`;
            if (!styles.has(mKey)) styles.set(mKey, mSig);
            else if (styles.get(mKey) !== mSig) {
              warn(
                'list-marker',
                path,
                `The list item at ${path.join('.')} shows the marker style of its list level's first item in Word.`
              );
            }
          }
        }
        visit(node.children, path);
      });
    };
    visit(nodes, []);
  };
  collectRoot(document.children);
  if (document.roots && renderedRoots) {
    for (const [root, children] of Object.entries(document.roots)) {
      if (renderedRoots.has(root)) collectRoot(children, root);
    }
  }
  return diagnostics;
};

const remapPageSettingsForProjection = (
  pageSettings: ReturnType<typeof readDocumentPageSettings>,
  locationMap: ReturnType<
    NativeAuthoredDocumentCapability['projectLocationMap']
  > | null,
  storedMainCount: number,
  projectedMainCount: number
) => {
  if (
    !pageSettings?.sections ||
    pageSettings.sections.length < 2 ||
    !locationMap
  ) {
    return pageSettings;
  }
  const mainMap = locationMap('main');
  return {
    ...pageSettings,
    sections: pageSettings.sections.map((section, idx) => {
      if (
        idx === (pageSettings.sections?.length ?? 0) - 1 ||
        section.afterBlockIndex === undefined
      ) {
        return section;
      }
      const bounded = Math.min(
        Math.max(0, section.afterBlockIndex),
        Math.max(0, storedMainCount - 1)
      );
      let mappedIdx = -1;
      for (let i = bounded; i >= 0; i -= 1) {
        try {
          const mp = mainMap.path([i]);
          if (mp?.[0] !== undefined) {
            mappedIdx = mp[0];
            break;
          }
        } catch {
          /* block omitted in projection */
        }
      }
      return {
        ...section,
        afterBlockIndex:
          mappedIdx < 0
            ? -1
            : Math.min(mappedIdx, Math.max(0, projectedMainCount - 1)),
      };
    }),
  };
};

const captureFromSnapshot = (
  editor: Editor,
  snapshot: CapturedExportSnapshot,
  projection: DocxExportOptions['projection'],
  comments: readonly DocxComment[],
  ctx: ExportCaptureContext &
    Readonly<{ resolveAuthor: (id: string) => string }>
): ExportCapture => {
  if (projection === 'review') {
    const tablePlugin = getPlateRuntime(editor).plugins.table;
    const tableType =
      tablePlugin && tablePlugin.enabled !== false
        ? (getCompiledPlateModel(editor).bindings.find(
            (b) => b.name === 'table'
          )?.elementType ?? undefined)
        : undefined;
    const { authored } = ctx;
    const review = createReviewProjection(
      {
        resolveAuthor: ctx.resolveAuthor,
        ...(authored
          ? {
              reviewOf: (n: unknown) =>
                authored.reviewOf(snapshot.stored, n, ctx.compiledSchema),
            }
          : {}),
        schema: ctx.schema,
        tableType,
        tableWidthState: getTableWidthState(editor, ctx.detached),
      },
      snapshot.stored
    );
    return Object.freeze({
      comments,
      diagnostics: Object.freeze([]),
      document: review.document,
      review,
      snapshot,
    });
  }

  const projected: DocxComment[] = [];
  const diagnostics: DocxDiagnostic[] = [];
  const locMap =
    snapshot.stored !== snapshot.document && ctx.authored
      ? ctx.authored.projectLocationMap(
          snapshot.stored,
          snapshot.document,
          projection,
          ctx.compiledSchema
        )
      : null;

  for (const comment of comments) {
    const mapped = comment.target
      ? locMap
        ? safeProjectRange(
            locMap,
            snapshot.stored,
            projection,
            comment.target.range
          )
        : comment.target.range
      : null;
    if (mapped === null && comment.target) {
      diagnostics.push({
        code: 'authored-lossy-projection',
        message: `The ${projection} projection omits comment ${comment.id} because it excludes all of the annotated content.`,
        severity: 'warning',
      });
    } else {
      projected.push(
        comment.target
          ? Object.freeze({
              ...comment,
              target: mapped ? Object.freeze({ range: mapped }) : null,
            })
          : comment
      );
    }
  }
  return Object.freeze({
    comments: Object.freeze(projected),
    diagnostics: Object.freeze(diagnostics),
    document: snapshot.document,
    locationMapForRoot: locMap,
    review: undefined,
    snapshot,
  });
};

export type SyncDocxCaptureResult =
  | Readonly<{ kind: 'exact'; result: DocxExportResult }>
  | Readonly<{
      capturedComments: readonly DocxComment[];
      capturedDocument: EditorDocumentValue;
      diagnostics: DocxDiagnostic[];
      dirtyRevisionAuthors: boolean;
      inkPassages: readonly DocxInkPassage[];
      kind: 'render';
      lease?: DocxSourceLease;
      pageSettings: PageSettings | null;
      pending: PendingCompiledDocx;
      stored: EditorDocumentValue;
    }>;

export const prepareSyncDocxExport = (
  editor: Editor,
  snapshot: CapturedExportSnapshot,
  captureContext: ExportCaptureContext,
  schemaIdentity: SchemaIdentity,
  captured: CapturedOutputOptions,
  hasCommentsOption: boolean,
  comments: readonly DocxComment[],
  detachedSchema?: CompiledEditorSchema
): SyncDocxCaptureResult => {
  const authorResolver = createAuthorResolver(captured.getAuthor);
  const resolvedAuthors = new Map<string, string>();
  if (captured.projection === 'review') {
    for (const id of collectStoredAuthorIds(snapshot.stored)) {
      resolvedAuthors.set(id, authorResolver.resolve(id));
    }
  }
  const sourceRes = resolveSourceExport(
    schemaIdentity,
    snapshot.stored,
    captured,
    hasCommentsOption,
    comments,
    resolvedAuthors
  );
  const pageSettings = readDocumentPageSettings(snapshot.stored);
  const storedHasBreaks = hasTopLevelSectionBreakNodes(
    snapshot.stored.children
  );
  const handledLayout = pageSettings !== null || storedHasBreaks;
  const metadata: readonly DocxDiagnostic[] = Object.keys(
    snapshot.stored.meta ?? {}
  ).some(
    (k) => k !== 'authored' && !(handledLayout && k === PAGE_SETTINGS_FIELD_KEY)
  )
    ? [
        {
          code: 'lossy-content',
          feature: 'document-metadata',
          impact: 'lossy',
          message: 'Plate document metadata is omitted from DOCX output.',
          severity: 'warning',
        },
      ]
    : [];

  if (sourceRes.kind === 'exact') {
    throwIfDocxAborted(captured.signal);
    const { authored } = captureContext;
    const exactDiags = [
      ...metadata,
      ...findTableReviewDiagnostics(
        {
          ...(authored
            ? {
                reviewOf: (n: unknown) =>
                  authored.reviewOf(
                    snapshot.stored,
                    n,
                    captureContext.compiledSchema
                  ),
              }
            : {}),
          schema: captureContext.schema,
        },
        snapshot.stored
      ),
      ...authorResolver.diagnostics(),
    ];
    return {
      kind: 'exact',
      result:
        rejectedLoss(exactDiags, captured.lossPolicy) ??
        Object.freeze({
          blob: sourceRes.lease.blob,
          diagnostics: Object.freeze(
            exactDiags as readonly DocxWarningDiagnostic[]
          ),
          ok: true,
        }),
    };
  }

  const capture = captureFromSnapshot(
    editor,
    snapshot,
    captured.projection,
    comments,
    {
      ...captureContext,
      resolveAuthor: authorResolver.resolve,
    }
  );

  const secBreakDiags: DocxDiagnostic[] = [];
  let effectiveBreakNodes: readonly unknown[] = capture.document.children;
  if (
    storedHasBreaks &&
    captured.projection === 'review' &&
    captureContext.authored
  ) {
    const { authored } = captureContext;
    const deleted = new Set<number>();
    snapshot.stored.children.forEach((node, idx) => {
      if (
        isElementNode(node) &&
        node.type === 'sectionBreak' &&
        'authored' in node &&
        node.authored
      ) {
        const { marks } = authored.reviewOf(
          snapshot.stored,
          node,
          captureContext.compiledSchema
        );
        if (marks.some((m) => m.kind === 'insert' || m.kind === 'delete')) {
          secBreakDiags.push({
            code: 'lossy-content',
            feature: 'section-properties-change',
            impact: 'lossy',
            message:
              'Tracked section break changes cannot be represented as revision marks in DOCX export.',
            path: [idx],
            root: 'main',
            severity: 'warning',
          });
        }
        if (marks.some((m) => m.kind === 'delete')) deleted.add(idx);
      }
    });
    if (deleted.size > 0) {
      effectiveBreakNodes = capture.document.children.map((n, i) =>
        deleted.has(i) ? { children: [{ text: '' }], type: 'paragraph' } : n
      );
    }
  }

  const effectivePageSettings = storedHasBreaks
    ? resolveDocxPageSettingsForNodes(effectiveBreakNodes, pageSettings, {
        storedHasBreaks: true,
      })
    : captured.projection === 'review'
      ? pageSettings
      : remapPageSettingsForProjection(
          pageSettings,
          capture.locationMapForRoot ?? null,
          snapshot.stored.children.length,
          capture.document.children.length
        );
  const storyRoots = collectPageLayoutStoryRoots(effectivePageSettings);
  const pending = compileDocxAstSync(editor, {
    comments: capture.comments,
    detachedSchema,
    document: capture.document,
    review: capture.review,
    ...(storyRoots.size > 0 ? { storyRoots } : {}),
    styles: captured.styles,
  });

  return {
    capturedComments: capture.comments,
    capturedDocument: capture.document,
    diagnostics: [
      ...sourceRes.diagnostics,
      ...metadata,
      ...authorResolver.diagnostics(),
      ...secBreakDiags,
      ...listDiagnostics(
        capture.document,
        pending.renderedRoots,
        getListStyleScheme(editor, captureContext.detached)
      ),
      ...pending.quoteDiagnostics,
      ...snapshot.diagnostics,
      ...capture.diagnostics,
    ],
    dirtyRevisionAuthors: sourceRes.dirtyRevisionAuthors,
    inkPassages:
      captured.includeInk && !captureContext.detached
        ? collectDocxInkPassages(editor)
        : [],
    kind: 'render',
    ...(sourceRes.lease ? { lease: sourceRes.lease } : {}),
    pageSettings: effectivePageSettings,
    pending,
    stored: snapshot.stored,
  };
};
