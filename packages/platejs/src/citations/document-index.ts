import {
  type CitationDocumentLike,
  type BibliographyEntry,
  type IndexCitationsOptions,
  type DocumentCitationIndex,
  DEFAULT_MAX_NODES,
  isValidCitationKey,
  type CitationTargetKind,
  type IndexedCitationTarget,
  type IndexedCitationOccurrence,
  type CitationDiagnostic,
  type CitationDocumentNode,
  hasAuthoredDeleteMark,
  isCitationTarget,
  parseCitationTargetKind,
  extractInlineTextFromNode,
  DEFAULT_VOID_CHIP_TYPES,
  TARGET_PREFIX_LABEL,
  isValidCitationKeys,
  type CitationForm,
  isValidCitationTextProp,
  compareCodePoints,
} from './citation-model';
import { formatShortAuthorName } from './formatting';

/**
 * Single-pass deterministic cross-reference and citation indexer across `main`
 * (and named `roots` by default). Never mutates document JSON.
 */
export function indexDocumentCitations(
  document: CitationDocumentLike,
  bibliography: readonly BibliographyEntry[] = [],
  options: IndexCitationsOptions = {}
): DocumentCitationIndex {
  const citationType = options.citationType ?? 'citation';
  const includeDeleted = options.includeDeleted === true;
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  const walkAllRoots = options.roots !== 'main';

  const bibMap = new Map<string, BibliographyEntry>();
  for (const entry of bibliography) {
    if (isValidCitationKey(entry.id) && !bibMap.has(entry.id)) {
      bibMap.set(entry.id, entry);
    }
  }

  const counters: Record<CitationTargetKind, number> = {
    eq: 0,
    fig: 0,
    sec: 0,
    tbl: 0,
  };
  const targets = new Map<string, IndexedCitationTarget>();
  const targetsList: IndexedCitationTarget[] = [];
  const citations: IndexedCitationOccurrence[] = [];
  const diagnostics: CitationDiagnostic[] = [];
  const duplicateLabels = new Set<string>();
  let visitedNodes = 0;
  let truncated = false;

  const walk = (
    nodes: readonly CitationDocumentNode[],
    rootName: string,
    parentPath: readonly number[]
  ) => {
    for (let idx = 0; idx < nodes.length; idx += 1) {
      if (visitedNodes >= maxNodes) {
        truncated = true;
        break;
      }
      visitedNodes += 1;
      const node = nodes[idx];
      if (!node || typeof node !== 'object') continue;
      if (!includeDeleted && hasAuthoredDeleteMark(node)) continue;

      const path = [...parentPath, idx];

      if (isCitationTarget(node.citationTarget)) {
        const target = node.citationTarget;
        const kind = parseCitationTargetKind(target.label);
        if (kind) {
          if (targets.has(target.label)) {
            if (!duplicateLabels.has(target.label)) {
              duplicateLabels.add(target.label);
              diagnostics.push({
                code: 'duplicate-label',
                key: target.label,
                message: `Duplicate cross-reference label "${target.label}".`,
                path,
                root: rootName,
              });
            }
          } else {
            counters[kind] += 1;
            const num = counters[kind];
            const fallbackCaption =
              target.caption && target.caption.trim().length > 0
                ? target.caption.trim()
                : extractInlineTextFromNode(
                    node,
                    includeDeleted,
                    DEFAULT_VOID_CHIP_TYPES
                  )
                    .replace(/\s+/g, ' ')
                    .trim();
            const indexed: IndexedCitationTarget = {
              ...(typeof node.id === 'string' ? { blockId: node.id } : {}),
              caption: fallbackCaption,
              displayLabel: `${TARGET_PREFIX_LABEL[kind]} ${num}`,
              kind,
              label: target.label,
              nodeType: typeof node.type === 'string' ? node.type : 'paragraph',
              number: num,
              path,
              root: rootName,
            };
            targets.set(target.label, indexed);
            targetsList.push(indexed);

            if (bibMap.has(target.label)) {
              diagnostics.push({
                code: 'label-bib-collision',
                key: target.label,
                message: `Cross-reference label "${target.label}" collides with a bibliography key.`,
                path,
                root: rootName,
              });
            }
          }
        }
      }

      if (node.type === citationType && isValidCitationKeys(node.keys)) {
        const form: CitationForm =
          node.form === 'narrative' ? 'narrative' : 'parenthetical';
        const locator = isValidCitationTextProp(node.locator)
          ? node.locator
          : undefined;
        const prefix = isValidCitationTextProp(node.prefix)
          ? node.prefix
          : undefined;
        const suffix = isValidCitationTextProp(node.suffix)
          ? node.suffix
          : undefined;

        citations.push({
          form,
          keys: [...node.keys],
          ...(locator ? { locator } : {}),
          path,
          ...(prefix ? { prefix } : {}),
          root: rootName,
          ...(suffix ? { suffix } : {}),
        });
        continue;
      }

      if (Array.isArray(node.children)) {
        walk(node.children, rootName, path);
      }
    }
  };

  if (Array.isArray(document.children)) {
    walk(document.children, 'main', []);
  }
  if (walkAllRoots && document.roots && typeof document.roots === 'object') {
    const rootNames = Object.keys(document.roots).sort(compareCodePoints);
    for (const rootName of rootNames) {
      const rootNodes = Object.hasOwn(document.roots, rootName)
        ? document.roots[rootName]
        : undefined;
      if (Array.isArray(rootNodes)) {
        walk(rootNodes, rootName, []);
      }
    }
  }

  const citedOrder: string[] = [];
  const citedSet = new Set<string>();
  const citationNumbers = new Map<string, number>();

  for (const occ of citations) {
    for (const key of occ.keys) {
      const hasTarget = targets.has(key);
      const hasBib = bibMap.has(key);
      if (hasTarget && hasBib) {
        diagnostics.push({
          code: 'label-bib-collision',
          key,
          message: `Citation key "${key}" matches both a document label and a bibliography entry.`,
          path: occ.path,
          root: occ.root,
        });
      } else if (!hasTarget && !hasBib) {
        diagnostics.push({
          code: 'unresolved-target',
          key,
          message: `Unresolved reference or citation key "@${key}".`,
          path: occ.path,
          root: occ.root,
        });
      } else if (!hasTarget && hasBib && !citedSet.has(key)) {
        citedSet.add(key);
        citedOrder.push(key);
        citationNumbers.set(key, citedOrder.length);
      }
    }
  }

  for (const id of bibMap.keys()) {
    if (!citedSet.has(id)) {
      diagnostics.push({
        code: 'uncited-entry',
        key: id,
        message: `Bibliography entry "@${id}" is not cited in the document.`,
      });
    }
  }

  // Deterministic year disambiguation (2024a..2024z, 2024aa..) across cited author+year pairs
  const formatDisambiguationSuffix = (indexNum: number): string => {
    let n = indexNum;
    let suffix = '';
    do {
      suffix = String.fromCharCode(97 + (n % 26)) + suffix;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return suffix;
  };
  const disambiguationSuffixes = new Map<string, string>();
  const authorYearBuckets = new Map<string, string[]>();
  for (const id of citedOrder) {
    const entry = bibMap.get(id);
    if (!entry?.year) continue;
    const bucketKey = `${formatShortAuthorName(entry.authors, 'apa', 'parenthetical', entry.title).toLowerCase()}|${entry.year}`;
    const list = authorYearBuckets.get(bucketKey) ?? [];
    list.push(id);
    authorYearBuckets.set(bucketKey, list);
  }
  for (const ids of authorYearBuckets.values()) {
    if (ids.length <= 1) continue;
    const sorted = [...ids].sort((a, b) => {
      const ea = bibMap.get(a);
      const eb = bibMap.get(b);
      const titleCmp = compareCodePoints(ea?.title ?? a, eb?.title ?? b);
      return titleCmp !== 0 ? titleCmp : compareCodePoints(a, b);
    });
    for (let idx = 0; idx < sorted.length; idx += 1) {
      const targetId = sorted[idx];
      if (targetId) {
        disambiguationSuffixes.set(targetId, formatDisambiguationSuffix(idx));
      }
    }
  }

  return {
    bibliography: bibMap,
    citationNumbers,
    citations,
    citedOrder,
    diagnostics,
    disambiguationSuffixes,
    targets,
    targetsList,
    ...(truncated ? { truncated: true } : {}),
  };
}
