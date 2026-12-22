import {
  type BibliographyEntry,
  type BibTeXDiagnostic,
  type CitationClusterInput,
  type CitationDiagnostic,
  type CitationDocumentLike,
  type CitationDocumentNode,
  type CitationForm,
  type CitationStyleId,
  type CitationTargetKind,
  compareCodePoints,
  type CslAuthor,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_INPUT_BYTES,
  DEFAULT_MAX_NODES,
  DEFAULT_VOID_CHIP_TYPES,
  type DocumentCitationIndex,
  extractInlineTextFromNode,
  type FormatCitationOptions,
  type FormattedBibliographyEntry,
  type FormattedBibliographyPart,
  type FormattedCitationCluster,
  type FormattedCitationKey,
  hasAuthoredDeleteMark,
  type IndexCitationsOptions,
  type IndexedCitationOccurrence,
  type IndexedCitationTarget,
  isCitationTarget,
  isValidCitationKey,
  isValidCitationKeys,
  isValidCitationTextProp,
  type ParseBibTeXOptions,
  type ParseBibTeXResult,
  parseCitationTargetKind,
  stripInvisibleFormatting,
  TARGET_PREFIX_LABEL,
} from './citations-01';
import { normalizeEntryType } from './citations-02';

function readCslAuthors(raw: unknown): readonly CslAuthor[] {
  if (!Array.isArray(raw)) return [];
  const out: CslAuthor[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const family =
      typeof rec.family === 'string' ? rec.family.trim() : undefined;
    const given = typeof rec.given === 'string' ? rec.given.trim() : undefined;
    const literal =
      typeof rec.literal === 'string' ? rec.literal.trim() : undefined;
    if (family || given || literal) {
      out.push({
        ...(family ? { family } : {}),
        ...(given ? { given } : {}),
        ...(literal ? { literal } : {}),
      });
    }
  }
  return out;
}

function readCslYear(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const m = /\d{4}/.exec(raw);
    return m ? m[0] : undefined;
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const dateParts = rec['date-parts'];
    if (
      Array.isArray(dateParts) &&
      Array.isArray(dateParts[0]) &&
      dateParts[0].length > 0
    ) {
      const y = String(dateParts[0][0]);
      if (/^\d{4}$/.test(y)) return y;
    }
    if (typeof rec.raw === 'string') {
      const m = /\d{4}/.exec(rec.raw);
      return m ? m[0] : undefined;
    }
  }
  return undefined;
}

/**
 * Parse a CSL-JSON array (or JSON string) into normalized `BibliographyEntry` records.
 */
export function parseCslJson(
  input: unknown,
  options: ParseBibTeXOptions = {}
): ParseBibTeXResult {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxInputBytes = options.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;
  const diagnostics: BibTeXDiagnostic[] = [];

  let parsed: unknown = input;
  if (typeof input === 'string') {
    if (input.length > maxInputBytes) {
      diagnostics.push({
        code: 'bibtex-input-limit',
        message: `CSL-JSON input exceeds maximum length of ${maxInputBytes} characters.`,
      });
      return { diagnostics, entries: [] };
    }
    try {
      parsed = JSON.parse(input);
    } catch {
      diagnostics.push({
        code: 'bibtex-malformed-entry',
        message: 'Invalid CSL-JSON syntax.',
      });
      return { diagnostics, entries: [] };
    }
  }

  if (!Array.isArray(parsed)) {
    diagnostics.push({
      code: 'bibtex-malformed-entry',
      message: 'CSL-JSON root must be an array of items.',
    });
    return { diagnostics, entries: [] };
  }

  const entries: BibliographyEntry[] = [];
  const seenKeys = new Set<string>();

  for (const item of parsed) {
    if (entries.length >= maxEntries) {
      diagnostics.push({
        code: 'bibtex-input-limit',
        message: `CSL-JSON entry count exceeded maximum of ${maxEntries}.`,
      });
      break;
    }
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      diagnostics.push({
        code: 'bibtex-malformed-entry',
        message: 'CSL-JSON item must be an object.',
      });
      continue;
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!isValidCitationKey(id)) {
      const invalidId = String(id);
      diagnostics.push({
        code: 'bibtex-invalid-key',
        key: invalidId,
        message: `Invalid CSL-JSON item id "${invalidId}".`,
      });
      continue;
    }
    if (seenKeys.has(id)) {
      diagnostics.push({
        code: 'bibtex-duplicate-key',
        key: id,
        message: `Duplicate CSL-JSON id "${id}"; keeping first definition.`,
      });
      continue;
    }
    seenKeys.add(id);

    const str = (k: string): string | undefined => {
      const v = rec[k];
      if (typeof v !== 'string') return undefined;
      const cleaned = stripInvisibleFormatting(v).trim();
      return cleaned.length > 0 ? cleaned : undefined;
    };

    const authors = readCslAuthors(rec.author ?? rec.authors);
    const editors = readCslAuthors(rec.editor ?? rec.editors);
    const year = readCslYear(rec.issued) ?? str('year');
    const title = str('title') ?? id;
    const containerTitle = str('container-title') ?? str('containerTitle');

    entries.push({
      authors,
      ...(containerTitle ? { containerTitle } : {}),
      ...((str('authority') ?? str('court'))
        ? { court: str('authority') ?? str('court') }
        : {}),
      ...(str('number') && normalizeEntryType(str('type') ?? 'misc') === 'case'
        ? { docket: str('number') }
        : {}),
      ...((str('DOI') ?? str('doi')) ? { doi: str('DOI') ?? str('doi') } : {}),
      ...(editors.length > 0 ? { editors } : {}),
      id,
      ...(str('issue') ? { issue: str('issue') } : {}),
      ...(str('jurisdiction') ? { jurisdiction: str('jurisdiction') } : {}),
      ...((str('page') ?? str('pages'))
        ? { pages: str('page') ?? str('pages') }
        : {}),
      ...(str('publisher-place') ? { place: str('publisher-place') } : {}),
      ...(str('publisher') ? { publisher: str('publisher') } : {}),
      ...(str('reporter') ? { reporter: str('reporter') } : {}),
      title,
      type: normalizeEntryType(str('type') ?? 'misc'),
      ...((str('URL') ?? str('url')) ? { url: str('URL') ?? str('url') } : {}),
      ...(str('volume') ? { volume: str('volume') } : {}),
      ...(year ? { year } : {}),
    });
  }

  return { diagnostics, entries };
}

function sanitizeBibTeXValue(value: string): string {
  return stripInvisibleFormatting(value)
    .replace(/[\r\n]+/g, ' ')
    .replaceAll('{', '(')
    .replaceAll('}', ')')
    .trim();
}

function formatAuthorListForBibTeX(authors: readonly CslAuthor[]): string {
  return authors
    .map((a) => {
      if (a.literal) return `{${sanitizeBibTeXValue(a.literal)}}`;
      if (a.family && a.given) {
        return `${sanitizeBibTeXValue(a.family)}, ${sanitizeBibTeXValue(a.given)}`;
      }
      return sanitizeBibTeXValue(a.family ?? a.given ?? '');
    })
    .filter(Boolean)
    .join(' and ');
}

/**
 * Serialize normalized `BibliographyEntry` records to injection-safe `.bib` text.
 */
export function formatBibTeX(entries: readonly BibliographyEntry[]): string {
  const blocks: string[] = [];

  for (const entry of entries) {
    if (!isValidCitationKey(entry.id)) continue;
    const bibType = entry.type;
    const lines: string[] = [`@${bibType}{${entry.id},`];
    const pushField = (name: string, val?: string) => {
      if (!val) return;
      const safe = sanitizeBibTeXValue(val);
      if (safe) lines.push(`  ${name} = {${safe}},`);
    };

    const authorStr = formatAuthorListForBibTeX(entry.authors);
    if (authorStr) lines.push(`  author = {${authorStr}},`);
    if (entry.editors && entry.editors.length > 0) {
      const editorStr = formatAuthorListForBibTeX(entry.editors);
      if (editorStr) lines.push(`  editor = {${editorStr}},`);
    }
    pushField('title', entry.title);
    if (entry.type === 'inproceedings') {
      pushField('booktitle', entry.containerTitle);
    } else {
      pushField('journal', entry.containerTitle);
    }
    pushField('year', entry.year);
    pushField('month', entry.month);
    pushField('volume', entry.volume);
    pushField('number', entry.issue);
    pushField('pages', entry.pages);
    pushField('publisher', entry.publisher);
    pushField('address', entry.place);
    pushField('doi', entry.doi);
    pushField('url', entry.url);
    pushField('court', entry.court);
    pushField('reporter', entry.reporter);
    pushField('docket', entry.docket);
    pushField('jurisdiction', entry.jurisdiction);
    lines.push('}');
    blocks.push(lines.join('\n'));
  }

  return blocks.join('\n\n');
}

function getPrimaryAuthorKey(entry: BibliographyEntry): string {
  const first = entry.authors[0];
  if (!first) return entry.title.slice(0, 24).toLowerCase();
  return (first.family ?? first.literal ?? first.given ?? '').toLowerCase();
}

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
              nodeType: typeof node.type === 'string' ? node.type : 'p',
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

function formatShortAuthorName(
  authors: readonly CslAuthor[],
  style: CitationStyleId,
  form: CitationForm,
  fallbackTitle?: string
): string {
  if (authors.length === 0) {
    if (fallbackTitle) {
      const words = fallbackTitle.trim().split(/\s+/).slice(0, 4);
      return words.join(' ');
    }
    return 'Anonymous';
  }
  const lastName = (a: CslAuthor | undefined) =>
    a?.family ?? a?.literal ?? a?.given ?? 'Unknown';
  if (authors.length === 1) return lastName(authors[0]);
  if (authors.length === 2) {
    const useAmpersand =
      style === 'bluebook' || (style === 'apa' && form === 'parenthetical');
    const joiner = useAmpersand ? ' & ' : ' and ';
    return `${lastName(authors[0])}${joiner}${lastName(authors[1])}`;
  }
  return `${lastName(authors[0])} et al.`;
}

function normalizeApaLocator(locator: string): string {
  const trimmed = locator.trim();
  const secMatch = /^(?:sec\.?|section)\s+(.+)$/i.exec(trimmed);
  if (secMatch?.[1]) {
    return `Section ${secMatch[1].trim()}`;
  }
  return trimmed;
}

function normalizeIeeeLocator(locator: string): string {
  const trimmed = locator.trim();
  const secMatch = /^(?:sec\.?|section)\s+(.+)$/i.exec(trimmed);
  if (secMatch?.[1]) {
    return `Sec. ${secMatch[1].trim()}`;
  }
  return trimmed;
}

function normalizeChicagoLocator(locator: string): string {
  const trimmed = locator.trim();
  const pageMatch = /^pp?\.\s*(.+)$/i.exec(trimmed);
  if (pageMatch?.[1]) {
    return pageMatch[1].trim().replace(/--+/g, '–');
  }
  return trimmed;
}

function normalizeBluebookLocator(locator: string): string {
  const trimmed = locator.trim();
  const secMatch = /^(?:sec\.?|section)\s+(.+)$/i.exec(trimmed);
  if (secMatch?.[1]) {
    return `§ ${secMatch[1].trim()}`;
  }
  const pageMatch = /^pp?\.\s*(.+)$/i.exec(trimmed);
  if (pageMatch?.[1]) {
    return pageMatch[1].trim().replace(/--+/g, '–');
  }
  return trimmed;
}

function extractFirstPage(pages: string | undefined): string | undefined {
  if (!pages) return undefined;
  const match = /^([A-Za-z0-9]+)/.exec(pages.trim());
  return match?.[1] ?? pages.trim();
}

function extractArxivId(containerTitle: string | undefined): string | null {
  if (!containerTitle) return null;
  const match = /\barXiv:([A-Za-z0-9._/-]+)\b/i.exec(containerTitle);
  return match?.[1] ?? null;
}

const BLUEBOOK_JOURNAL_MAP: Readonly<Record<string, string>> = {
  'advances in neural information processing systems':
    'Advances Neural Info. Processing Sys.',
  'journal of applied corporate finance': 'J. Applied Corp. Fin.',
  'journal of empirical legal studies': 'J. Empirical Legal Stud.',
  'journal of finance': 'J. Fin.',
  'journal of financial economics': 'J. Fin. Econ.',
  'the journal of finance': 'J. Fin.',
};

const IEEE_JOURNAL_MAP: Readonly<Record<string, string>> = {
  'advances in neural information processing systems':
    'Adv. Neural Inf. Process. Syst.',
  'journal of applied corporate finance': 'J. Appl. Corp. Finance',
  'journal of empirical legal studies': 'J. Empirical Legal Stud.',
  'journal of finance': 'J. Finance',
  'journal of financial economics': 'J. Financial Econ.',
  'the journal of finance': 'J. Finance',
};

function abbreviateBluebookCaseTitle(title: string): string {
  return title
    .replace(/\bStockholder\b/g, "S'holder")
    .replace(/\bLitigation\b/g, 'Litig.')
    .replace(/\bCorporation\b/g, 'Corp.')
    .replace(/\bCompany\b/g, 'Co.')
    .replace(/\bAssociation\b/g, "Ass'n")
    .replace(/\bDepartment\b/g, "Dep't")
    .replace(/\bUniversity\b/g, 'Univ.');
}

function abbreviateBluebookJournal(containerTitle: string): string {
  const arxivId = extractArxivId(containerTitle);
  if (arxivId) return `arXiv:${arxivId}`;
  const key = containerTitle.trim().toLowerCase();
  return BLUEBOOK_JOURNAL_MAP[key] ?? containerTitle;
}

function abbreviateIeeeJournal(containerTitle: string): string {
  const key = containerTitle.trim().toLowerCase();
  return IEEE_JOURNAL_MAP[key] ?? containerTitle;
}

function formatEntryInlineParts(
  entry: BibliographyEntry,
  index: DocumentCitationIndex,
  style: CitationStyleId,
  form: CitationForm,
  locator?: string
): readonly FormattedBibliographyPart[] {
  const suffix = index.disambiguationSuffixes.get(entry.id) ?? '';
  const yearStr = entry.year ? `${entry.year}${suffix}` : 'n.d.';
  const parts: FormattedBibliographyPart[] = [];

  if (style === 'ieee') {
    const num = index.citationNumbers.get(entry.id) ?? '?';
    const ieeeLoc = locator ? normalizeIeeeLocator(locator) : undefined;
    pushPart(parts, ieeeLoc ? `[${num}, ${ieeeLoc}]` : `[${num}]`);
    return parts;
  }

  if (style === 'bluebook') {
    const bluebookLoc = locator ? normalizeBluebookLocator(locator) : undefined;
    if (entry.type === 'case') {
      const citePart = [
        entry.volume,
        entry.reporter,
        extractFirstPage(entry.pages),
      ]
        .filter(Boolean)
        .join(' ');
      const pinPart = bluebookLoc ? `, ${bluebookLoc}` : '';
      const courtYear = [entry.court, entry.year].filter(Boolean).join(' ');
      const tail = courtYear ? ` (${courtYear})` : '';
      pushPart(parts, entry.title, true);
      pushPart(parts, `${citePart ? `, ${citePart}` : ''}${pinPart}${tail}`);
      return parts;
    }
    const author = formatAuthorsBluebook(entry.authors) || entry.title;
    const journal = entry.containerTitle
      ? abbreviateBluebookJournal(entry.containerTitle)
      : undefined;
    const firstPage = extractFirstPage(entry.pages);
    const venue = [entry.volume, journal, firstPage].filter(Boolean).join(' ');
    const pinPart = bluebookLoc ? `, ${bluebookLoc}` : '';
    pushPart(parts, `${author}, `);
    pushPart(parts, entry.title, true);
    pushPart(parts, `${venue ? `, ${venue}` : ''}${pinPart} (${yearStr})`);
    return parts;
  }

  const author = formatShortAuthorName(entry.authors, style, form, entry.title);
  const isCase = entry.type === 'case';
  const loc = locator
    ? `, ${
        style === 'chicago-author-date'
          ? normalizeChicagoLocator(locator)
          : normalizeApaLocator(locator)
      }`
    : '';

  if (style === 'chicago-author-date') {
    pushPart(parts, author, isCase);
    pushPart(
      parts,
      form === 'narrative' ? ` (${yearStr}${loc})` : ` ${yearStr}${loc}`
    );
    return parts;
  }

  // APA 7th
  pushPart(parts, author, isCase);
  pushPart(
    parts,
    form === 'narrative' ? ` (${yearStr}${loc})` : `, ${yearStr}${loc}`
  );
  return parts;
}

/**
 * Format an inline citation or cross-reference cluster deterministically.
 * Resolves keys label-first, then bibliography (both = collision).
 */
export function formatCitationCluster(
  input: CitationClusterInput,
  index: DocumentCitationIndex,
  options: FormatCitationOptions = {}
): FormattedCitationCluster {
  const style: CitationStyleId = options.style ?? 'apa';
  const form: CitationForm = input.form ?? 'parenthetical';
  const entryForm: CitationForm =
    form === 'narrative' && input.keys.length === 1
      ? 'narrative'
      : 'parenthetical';
  const items: FormattedCitationKey[] = [];
  let hasCollision = false;
  let hasUnresolved = false;

  for (const key of input.keys) {
    const target = index.targets.get(key);
    const bib = index.bibliography.get(key);

    if (target && bib) {
      hasCollision = true;
      const text = `?@${key} (collision)`;
      items.push({ key, kind: 'collision', parts: [{ text }], text });
    } else if (target) {
      const text = input.locator
        ? `${target.displayLabel}, ${input.locator}`
        : target.displayLabel;
      items.push({
        key,
        kind: 'cross-ref',
        parts: [{ text }],
        text,
      });
    } else if (bib) {
      const itemParts = formatEntryInlineParts(
        bib,
        index,
        style,
        entryForm,
        input.locator
      );
      items.push({
        key,
        kind: 'bibliography',
        parts: itemParts,
        text: itemParts.map((p) => p.text).join(''),
      });
    } else {
      hasUnresolved = true;
      const text = `?@${key}`;
      items.push({ key, kind: 'unresolved', parts: [{ text }], text });
    }
  }

  const allBib =
    items.length > 0 && items.every((item) => item.kind === 'bibliography');
  const prefix = input.prefix ? `${input.prefix} ` : '';
  const suffix = input.suffix ? `; ${input.suffix}` : '';

  if (allBib && style === 'apa' && items.length > 1) {
    items.sort((a, b) => {
      const ea = index.bibliography.get(a.key);
      const eb = index.bibliography.get(b.key);
      if (!ea || !eb) return 0;
      return compareCodePoints(
        getPrimaryAuthorKey(ea),
        getPrimaryAuthorKey(eb)
      );
    });
  }

  const clusterParts: FormattedBibliographyPart[] = [];
  const appendItemParts = (item: FormattedCitationKey) => {
    if (item.parts) {
      for (const p of item.parts) {
        pushPart(clusterParts, p.text, Boolean(p.italic));
      }
    } else {
      pushPart(clusterParts, item.text);
    }
  };

  if (allBib && style === 'ieee') {
    const loc = input.locator ? `, ${normalizeIeeeLocator(input.locator)}` : '';
    const bracketed = input.keys.map((k, idx) => {
      const num = index.citationNumbers.get(k) ?? '?';
      const pre = idx === 0 ? prefix : '';
      const suf = idx === input.keys.length - 1 ? suffix : '';
      return `[${pre}${num}${loc}${suf}]`;
    });
    pushPart(clusterParts, bracketed.join(', '));
  } else if (allBib && (style === 'apa' || style === 'chicago-author-date')) {
    const firstItem = items[0];
    if (form === 'narrative' && items.length === 1 && firstItem) {
      if (prefix) pushPart(clusterParts, prefix);
      appendItemParts(firstItem);
      if (input.suffix) pushPart(clusterParts, ` (${input.suffix})`);
    } else {
      pushPart(clusterParts, `(${prefix}`);
      items.forEach((it, idx) => {
        if (idx > 0) pushPart(clusterParts, '; ');
        appendItemParts(it);
      });
      pushPart(clusterParts, `${suffix})`);
    }
  } else {
    if (prefix) pushPart(clusterParts, prefix);
    items.forEach((it, idx) => {
      if (idx > 0) pushPart(clusterParts, '; ');
      appendItemParts(it);
    });
    if (input.suffix) pushPart(clusterParts, ` ${input.suffix}`);
  }

  const text = clusterParts.map((p) => p.text).join('');
  return {
    hasCollision,
    hasUnresolved,
    items,
    parts: clusterParts,
    text,
  };
}

function formatAuthorInitials(given: string | undefined): string {
  return (given ?? '')
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}.`)
    .join(' ');
}

function formatFullAuthorApa(author: CslAuthor): string {
  if (author.literal) return author.literal;
  const initials = formatAuthorInitials(author.given);
  if (author.family && initials) return `${author.family}, ${initials}`;
  return author.family ?? author.given ?? 'Unknown';
}

function formatFullAuthorIeee(author: CslAuthor): string {
  if (author.literal) return author.literal;
  const initials = formatAuthorInitials(author.given);
  if (initials && author.family) return `${initials} ${author.family}`;
  return author.family ?? author.given ?? 'Unknown';
}

function formatFullAuthorInverted(author: CslAuthor): string {
  if (author.literal) return author.literal;
  if (author.family && author.given) return `${author.family}, ${author.given}`;
  return author.family ?? author.given ?? 'Unknown';
}

function formatFullAuthorPlain(author: CslAuthor): string {
  if (author.literal) return author.literal;
  if (author.given && author.family) return `${author.given} ${author.family}`;
  return author.family ?? author.given ?? 'Unknown';
}

function formatAuthorsChicago(authors: readonly CslAuthor[]): string {
  if (authors.length === 0) return '';
  const first = authors[0];
  if (authors.length === 1) return first ? formatFullAuthorInverted(first) : '';
  if (authors.length > 6) {
    const middle = authors.slice(1, 3).map(formatFullAuthorPlain).join(', ');
    return `${first ? formatFullAuthorInverted(first) : ''}, ${middle}, et al.`;
  }
  const rest = authors.slice(1).map(formatFullAuthorPlain);
  const last = rest.at(-1);
  if (authors.length === 2) {
    return `${first ? formatFullAuthorInverted(first) : ''}, and ${last ?? ''}`;
  }
  return `${first ? formatFullAuthorInverted(first) : ''}, ${rest.slice(0, -1).join(', ')}, and ${last ?? ''}`;
}

function appendAuthorsIeee(
  parts: FormattedBibliographyPart[],
  authors: readonly CslAuthor[]
) {
  if (authors.length === 0) return;
  if (authors.length === 1) {
    pushPart(parts, authors[0] ? formatFullAuthorIeee(authors[0]) : '');
    return;
  }
  if (authors.length === 2) {
    pushPart(
      parts,
      `${authors[0] ? formatFullAuthorIeee(authors[0]) : ''} and ${authors[1] ? formatFullAuthorIeee(authors[1]) : ''}`
    );
    return;
  }
  if (authors.length >= 7) {
    pushPart(parts, `${authors[0] ? formatFullAuthorIeee(authors[0]) : ''} `);
    pushPart(parts, 'et al.', true);
    return;
  }
  const formatted = authors.map(formatFullAuthorIeee);
  pushPart(
    parts,
    `${formatted.slice(0, -1).join(', ')}, and ${formatted.at(-1) ?? ''}`
  );
}

function formatAuthorsBluebook(authors: readonly CslAuthor[]): string {
  if (authors.length === 0) return '';
  if (authors.length === 1) {
    return authors[0] ? formatFullAuthorPlain(authors[0]) : '';
  }
  if (authors.length === 2) {
    return `${authors[0] ? formatFullAuthorPlain(authors[0]) : ''} & ${authors[1] ? formatFullAuthorPlain(authors[1]) : ''}`;
  }
  return `${authors[0] ? formatFullAuthorPlain(authors[0]) : ''} et al.`;
}

function shouldKeepWordCase(word: string): boolean {
  const letters = word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
  if (letters.length === 0) return true;
  // Preserve acronyms (AI, IO, SaaS, ROUGE-L) and mixed-case proper nouns (FlashAttention, arXiv).
  if (/[A-Z]/.test(letters.slice(1))) return true;
  if (/^[A-Z0-9]{2,}$/.test(letters)) return true;
  return false;
}

function toApaSentenceCase(title: string): string {
  let capitalizeNext = true;
  return title.replace(/\S+/g, (token) => {
    const startOfSegment = capitalizeNext;
    capitalizeNext = /[:?!—]$/.test(token);

    if (token.includes('-')) {
      const subparts = token.split('-');
      return subparts
        .map((part, idx) => {
          if (idx === 0 && startOfSegment) return part;
          if (shouldKeepWordCase(part)) return part;
          return part.toLowerCase();
        })
        .join('-');
    }

    if (startOfSegment || shouldKeepWordCase(token)) {
      return token;
    }
    return token.toLowerCase();
  });
}

function normalizePageRange(pages: string | undefined): string | undefined {
  return pages ? pages.replace(/--+/g, '–') : undefined;
}

function formatChicagoPageRange(pages: string | undefined): string | undefined {
  const normalized = normalizePageRange(pages);
  if (!normalized) return undefined;
  const match = /^(\d+)–(\d+)$/.exec(normalized);
  if (!match?.[1] || !match[2]) return normalized;
  const startStr = match[1];
  const endStr = match[2];
  const start = Number(startStr);
  if (start < 100 || start % 100 === 0 || startStr.length !== endStr.length) {
    return normalized;
  }
  if (start % 100 < 10) {
    const startPrefix = startStr.slice(0, -1);
    const endPrefix = endStr.slice(0, -1);
    return startPrefix === endPrefix
      ? `${startStr}–${endStr.slice(-1)}`
      : normalized;
  }
  let diffIdx = 0;
  while (diffIdx < startStr.length && startStr[diffIdx] === endStr[diffIdx]) {
    diffIdx += 1;
  }
  const kept = Math.max(2, startStr.length - diffIdx);
  return kept < endStr.length
    ? `${startStr}–${endStr.slice(endStr.length - kept)}`
    : normalized;
}

function pushPart(
  parts: FormattedBibliographyPart[],
  text: string,
  italic = false
) {
  if (!text) return;
  const prev = parts.at(-1);
  if (prev && Boolean(prev.italic) === italic) {
    parts[parts.length - 1] = italic
      ? { italic: true, text: `${prev.text}${text}` }
      : { text: `${prev.text}${text}` };
    return;
  }
  parts.push(italic ? { italic: true, text } : { text });
}

function cleanupParts(
  parts: readonly FormattedBibliographyPart[]
): readonly FormattedBibliographyPart[] {
  const out: FormattedBibliographyPart[] = [];
  for (const part of parts) {
    const cleaned = part.text.replace(/(?<!\.)\.\.(?!\.)/g, '.');
    pushPart(out, cleaned, Boolean(part.italic));
  }
  return out;
}

function formatBibliographyParts(
  entry: BibliographyEntry,
  citationNumber: number,
  index: DocumentCitationIndex,
  style: CitationStyleId
): readonly FormattedBibliographyPart[] {
  const suffix = index.disambiguationSuffixes.get(entry.id) ?? '';
  const year = entry.year ? `${entry.year}${suffix}` : 'n.d.';
  const doiTail = entry.doi ? ` https://doi.org/${entry.doi}` : '';
  const pages = normalizePageRange(entry.pages);
  const parts: FormattedBibliographyPart[] = [];

  if (style === 'ieee') {
    if (entry.type === 'case') {
      const reporter = [entry.volume, entry.reporter, pages]
        .filter(Boolean)
        .join(' ');
      const courtYear = [entry.court, entry.year].filter(Boolean).join(' ');
      pushPart(
        parts,
        `[${citationNumber}] ${entry.title}${reporter ? `, ${reporter}` : ''}${courtYear ? ` (${courtYear})` : ''}.`
      );
      return cleanupParts(parts);
    }
    const ieeeTitle = toApaSentenceCase(entry.title);
    const ieeeArxivId = extractArxivId(entry.containerTitle);
    pushPart(parts, `[${citationNumber}] `);
    if (entry.authors.length > 0) {
      appendAuthorsIeee(parts, entry.authors);
      pushPart(parts, ', ');
    }
    pushPart(parts, `“${ieeeTitle},”`);
    if (ieeeArxivId) {
      pushPart(parts, ` ${year}, arXiv:${ieeeArxivId}.`);
      return cleanupParts(parts);
    }
    const vol = entry.volume ? `, vol. ${entry.volume}` : '';
    const iss = entry.issue ? `, no. ${entry.issue}` : '';
    const pgs = pages ? `, pp. ${pages}` : '';
    if (entry.containerTitle) {
      pushPart(parts, ' ');
      pushPart(parts, abbreviateIeeeJournal(entry.containerTitle), true);
    }
    const ieeeDoi = entry.doi ? `, doi: ${entry.doi}.` : '.';
    pushPart(parts, `${vol}${iss}${pgs}, ${year}${ieeeDoi}`);
    return cleanupParts(parts);
  }

  if (style === 'bluebook') {
    if (entry.type === 'case') {
      const reporter = [
        entry.volume,
        entry.reporter,
        extractFirstPage(entry.pages),
      ]
        .filter(Boolean)
        .join(' ');
      const courtYear = [entry.court, entry.year].filter(Boolean).join(' ');
      const docket = entry.docket ? `, No. ${entry.docket}` : '';
      pushPart(parts, abbreviateBluebookCaseTitle(entry.title), true);
      pushPart(
        parts,
        `${docket}${reporter ? `, ${reporter}` : ''}${courtYear ? ` (${courtYear})` : ''}.`
      );
      return cleanupParts(parts);
    }
    const authors = formatAuthorsBluebook(entry.authors);
    const journal = entry.containerTitle
      ? abbreviateBluebookJournal(entry.containerTitle)
      : undefined;
    const firstPage = extractFirstPage(entry.pages);
    const venue = [entry.volume, journal, firstPage].filter(Boolean).join(' ');
    const jur = [entry.jurisdiction, entry.year].filter(Boolean).join(' ');
    const bluebookDoi = entry.doi ? `, https://doi.org/${entry.doi}.` : '.';
    if (authors) pushPart(parts, `${authors}, `);
    pushPart(parts, entry.title, true);
    pushPart(
      parts,
      `${venue ? `, ${venue}` : ''}${jur ? ` (${jur})` : ''}${bluebookDoi}`
    );
    return cleanupParts(parts);
  }

  if (style === 'chicago-author-date') {
    if (entry.type === 'case') {
      const reporter = [entry.volume, entry.reporter, pages]
        .filter(Boolean)
        .join(' ');
      const courtYear = [entry.court, entry.year].filter(Boolean).join(' ');
      pushPart(parts, entry.title, true);
      pushPart(
        parts,
        `${reporter ? `, ${reporter}` : ''}${courtYear ? ` (${courtYear})` : ''}.`
      );
      return cleanupParts(parts);
    }
    const authors = formatAuthorsChicago(entry.authors);
    const chicagoArxivId = extractArxivId(entry.containerTitle);
    const chicagoDoiTail = entry.doi ? ` https://doi.org/${entry.doi}.` : '';
    pushPart(
      parts,
      `${authors ? `${authors}. ` : ''}${year}. “${entry.title}.”`
    );
    if (chicagoArxivId) {
      pushPart(
        parts,
        ` Preprint, arXiv. https://arxiv.org/abs/${chicagoArxivId}.`
      );
      return cleanupParts(parts);
    }
    const volIss = entry.volume
      ? ` ${entry.volume}${entry.issue ? ` (${entry.issue})` : ''}`
      : '';
    const chicagoPages = formatChicagoPageRange(entry.pages);
    const pgs = chicagoPages ? `: ${chicagoPages}` : '';
    const pub =
      !entry.containerTitle && entry.publisher
        ? ` ${entry.place ? `${entry.place}: ` : ''}${entry.publisher}.`
        : '.';
    if (entry.containerTitle) {
      pushPart(parts, ' ');
      pushPart(parts, entry.containerTitle, true);
    }
    pushPart(parts, `${volIss}${pgs}${pub}${chicagoDoiTail}`);
    return cleanupParts(parts);
  }

  // APA 7th
  if (entry.type === 'case') {
    const reporter = [entry.volume, entry.reporter, pages]
      .filter(Boolean)
      .join(' ');
    const courtYear = [entry.court, entry.year].filter(Boolean).join(' ');
    pushPart(
      parts,
      `${entry.title}${reporter ? `, ${reporter}` : ''}${courtYear ? ` (${courtYear})` : ''}.`
    );
    return cleanupParts(parts);
  }
  const firstAuthor = entry.authors[0];
  const lastAuthor = entry.authors.at(-1);
  const authors =
    entry.authors.length === 0
      ? ''
      : entry.authors.length === 1
        ? firstAuthor
          ? formatFullAuthorApa(firstAuthor)
          : ''
        : `${entry.authors
            .slice(0, -1)
            .map(formatFullAuthorApa)
            .join(
              ', '
            )}, & ${lastAuthor ? formatFullAuthorApa(lastAuthor) : ''}`;
  const apaTitle = toApaSentenceCase(entry.title);
  const titleEnd = /[?!.]$/.test(apaTitle) ? '' : '.';
  const arxivId = extractArxivId(entry.containerTitle);
  if (arxivId) {
    pushPart(parts, `${authors ? `${authors} ` : ''}(${year}). `);
    pushPart(parts, apaTitle, true);
    pushPart(parts, `${titleEnd} arXiv. https://arxiv.org/abs/${arxivId}`);
    return cleanupParts(parts);
  }
  pushPart(
    parts,
    `${authors ? `${authors} ` : ''}(${year}). ${apaTitle}${titleEnd}`
  );
  if (entry.containerTitle) {
    pushPart(parts, ' ');
    pushPart(parts, entry.containerTitle, true);
  }
  if (entry.volume) {
    pushPart(parts, ', ');
    pushPart(parts, entry.volume, true);
    if (entry.issue) {
      pushPart(parts, `(${entry.issue})`);
    }
  }
  if (pages) {
    pushPart(parts, `, ${pages}`);
  }
  const pub =
    !entry.containerTitle && entry.publisher ? ` ${entry.publisher}.` : '.';
  pushPart(parts, `${pub}${doiTail}`);
  return cleanupParts(parts);
}

/**
 * Format cited bibliography entries deterministically in citation order (`ieee`)
 * or author/year/title code-point order (`apa`, `chicago-author-date`, `bluebook`).
 */
export function formatBibliography(
  index: DocumentCitationIndex,
  options: FormatCitationOptions = {}
): readonly FormattedBibliographyEntry[] {
  const style: CitationStyleId = options.style ?? 'apa';
  const ids = [...index.citedOrder];

  if (style !== 'ieee') {
    ids.sort((a, b) => {
      const ea = index.bibliography.get(a);
      const eb = index.bibliography.get(b);
      if (!ea || !eb) return compareCodePoints(a, b);
      const authorCmp = compareCodePoints(
        getPrimaryAuthorKey(ea),
        getPrimaryAuthorKey(eb)
      );
      if (authorCmp !== 0) return authorCmp;
      const yearCmp = compareCodePoints(ea.year ?? '', eb.year ?? '');
      if (yearCmp !== 0) return yearCmp;
      const titleCmp = compareCodePoints(ea.title, eb.title);
      return titleCmp !== 0 ? titleCmp : compareCodePoints(a, b);
    });
  }

  const out: FormattedBibliographyEntry[] = [];
  for (const id of ids) {
    const entry = index.bibliography.get(id);
    if (!entry) continue;
    const citationNumber = index.citationNumbers.get(id) ?? out.length + 1;
    const parts = formatBibliographyParts(entry, citationNumber, index, style);
    out.push({
      citationNumber,
      entry,
      id,
      parts,
      text: parts.map((part) => part.text).join(''),
    });
  }
  return out;
}
