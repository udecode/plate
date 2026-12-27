import {
  type Descendant,
  type Editor,
  type ElementNode,
  getPluginStore,
  hasPlugin,
  isElementNode,
  type Path,
} from '../../../core';
import { PAGE_SETTINGS_FIELD_KEY } from '../../../pagination';
import { docxLossyContent } from '../../internal/diagnostics';
import {
  isCompatibleLevelLabel,
  isListLevels,
  type ListStyleScheme,
  resolveElementListStyle,
} from '../../internal/listAndTableHelpers.internal';
import { toWordLevelRules, toWordLvlText } from '../../internal/numbering';
import {
  type EditorDocumentValue,
  getPlateRuntime,
} from '../../internal/plateAdapter.internal';
import type { DocxCommentAuthor, DocxDiagnostic } from '../../internal/types';
import type {
  CapturedExportSnapshot,
  ExportCaptureContext,
} from './exportTypes';

export const getListStyleScheme = (
  editor: Editor,
  detached: boolean
): ListStyleScheme | undefined => {
  const runtime = getPlateRuntime(editor);
  const plugin = runtime.plugins.list;

  if (!plugin || plugin.enabled === false) return undefined;
  if (!detached && hasPlugin(editor, 'list')) {
    const storeState = getPluginStore<{ defaultLevelStyles?: ListStyleScheme }>(
      editor,
      'list'
    ).get();
    if (storeState?.defaultLevelStyles !== undefined) {
      return storeState.defaultLevelStyles;
    }
  }

  return (
    plugin.initialState as { defaultLevelStyles?: ListStyleScheme } | undefined
  )?.defaultLevelStyles;
};

export const createExportAuthorResolver = (
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined
) => {
  const cache = new Map<string, string>();
  const userIdsByName = new Map<string, Set<string>>();

  const resolve = (userId: string): string => {
    const cached = cache.get(userId);

    if (cached !== undefined) return cached;
    const raw = getAuthor?.(userId);
    const trimmed = typeof raw?.name === 'string' ? raw.name.trim() : '';
    const resolved = trimmed.length > 0 ? trimmed : userId;

    cache.set(userId, resolved);
    let ids = userIdsByName.get(resolved);

    if (!ids) {
      ids = new Set();
      userIdsByName.set(resolved, ids);
    }
    ids.add(userId);

    return resolved;
  };

  const diagnostics = (): readonly DocxDiagnostic[] => {
    const out: DocxDiagnostic[] = [];

    for (const [displayName, ids] of userIdsByName) {
      if (ids.size > 1) {
        out.push(
          docxLossyContent({
            feature: 'revision-author',
            message: `Multiple tracked-change author IDs (${[...ids].join(', ')}) resolved to the same Word display name "${displayName}".`,
          })
        );
      }
    }

    return out;
  };

  return { diagnostics, resolve };
};

export const metadataDiagnostics = (
  document: EditorDocumentValue,
  handledPageLayout: boolean
): readonly DocxDiagnostic[] => {
  const nativeMeta = Object.keys(document.meta ?? {}).filter(
    (key) =>
      key !== 'authored' &&
      !(handledPageLayout && key === PAGE_SETTINGS_FIELD_KEY)
  );

  return nativeMeta.length > 0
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

export const collectSectionBreakReviewState = (
  snapshot: CapturedExportSnapshot,
  documentChildren: readonly unknown[],
  captureContext: ExportCaptureContext
): Readonly<{
  diagnostics: readonly DocxDiagnostic[];
  effectiveBreakNodes: readonly unknown[];
}> => {
  const diagnostics: DocxDiagnostic[] = [];
  let effectiveBreakNodes: readonly unknown[] = documentChildren;
  const { authored, compiledSchema } = captureContext;

  if (!authored) {
    return { diagnostics, effectiveBreakNodes };
  }

  const deletedBreakIndices = new Set<number>();

  snapshot.stored.children.forEach((node, index) => {
    if (
      typeof node === 'object' &&
      node !== null &&
      'type' in node &&
      node.type === 'sectionBreak' &&
      'authored' in node &&
      node.authored
    ) {
      const { marks } = authored.reviewOf(
        snapshot.stored,
        node,
        compiledSchema
      );
      const hasInsertOrDelete = marks.some(
        (entry) => entry.kind === 'insert' || entry.kind === 'delete'
      );

      if (hasInsertOrDelete) {
        diagnostics.push({
          code: 'lossy-content',
          feature: 'section-properties-change',
          impact: 'lossy',
          message:
            'Tracked section break changes cannot be represented as revision marks in DOCX export.',
          path: [index],
          root: 'main',
          severity: 'warning',
        });
      }
      if (marks.some((entry) => entry.kind === 'delete')) {
        deletedBreakIndices.add(index);
      }
    }
  });

  if (deletedBreakIndices.size > 0) {
    effectiveBreakNodes = documentChildren.map((node, index) =>
      deletedBreakIndices.has(index)
        ? { children: [{ text: '' }], type: 'paragraph' }
        : node
    );
  }

  return { diagnostics, effectiveBreakNodes };
};

const isNumberedOrTask = (node: ElementNode) =>
  node.listType === 'numbered' || node.listType === 'task';

const canShareListWithOtherKind = (node: ElementNode) =>
  node.listType !== 'bulleted' || typeof node.listId === 'string';

export const listDiagnostics = (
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
    ) => {
      diagnostics.push({
        code: 'lossy-content',
        feature,
        impact: 'lossy',
        message,
        path,
        ...(root === undefined ? {} : { root }),
        severity: 'warning',
      });
    };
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

          if (canShareListWithOtherKind(node)) {
            const kind = numbered ? 'numbered' : 'unordered';
            const first = kinds.get(level);

            if (first === undefined) {
              kinds.set(level, kind);
            } else if (first !== kind) {
              warn(
                'list-structure',
                path,
                `The list item at ${path.join('.')} is not part of its list in Word, because the first item at its list level is ${first}.`
              );
            }
          }
          if (isNumberedOrTask(node) || listId.length > 0) {
            if (!firstLevels.has(listId)) {
              firstLevels.set(listId, node.listLevels);
            }
            if (!rules.has(listId)) {
              rules.set(listId, levelRules);
            } else if (rules.get(listId) !== levelRules) {
              warn(
                'list-structure',
                path,
                `The list item at ${path.join('.')} takes the level rules of its list's first item in Word.`
              );
            }
            if (
              isNumberedOrTask(node) &&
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
            const effectiveLabel =
              node.listType === 'bulleted' &&
              explicitStyle === undefined &&
              isCompatibleLevelLabel('bulleted', levelRule?.label)
                ? levelRule.label
                : numbered
                  ? isCompatibleLevelLabel('numbered', levelRule?.label)
                    ? levelRule.label
                    : toWordLvlText(resolvedStyle, Math.max(1, indent) - 1)
                  : '';
            const markerLevel = `${listId}:${node.listType}:${indent}`;
            const markerSignature = `${node.listType}:${resolvedStyle}:${effectiveLabel}`;

            if (!styles.has(markerLevel)) {
              styles.set(markerLevel, markerSignature);
            } else if (styles.get(markerLevel) !== markerSignature) {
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
      if (renderedRoots.has(root)) {
        collectRoot(children, root);
      }
    }
  }

  return diagnostics;
};
