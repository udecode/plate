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
    const bucketKey = `${formatShortAuthorName(entry.authors, 'apa', entry.title).toLowerCase()}|${entry.year}`;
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
    const joiner = style === 'apa' ? ' & ' : ' and ';
    return `${lastName(authors[0])}${joiner}${lastName(authors[1])}`;
  }
  return `${lastName(authors[0])} et al.`;
}

function formatEntryInline(
  entry: BibliographyEntry,
  index: DocumentCitationIndex,
  style: CitationStyleId,
  form: CitationForm,
  locator?: string
): string {
  const suffix = index.disambiguationSuffixes.get(entry.id) ?? '';
  const yearStr = entry.year ? `${entry.year}${suffix}` : 'n.d.';
  const loc = locator ? `, ${locator}` : '';

  if (style === 'ieee') {
    const num = index.citationNumbers.get(entry.id) ?? '?';
    return locator ? `[${num}, ${locator}]` : `[${num}]`;
  }

  if (style === 'bluebook') {
    if (entry.type === 'case') {
      const citePart = [entry.volume, entry.reporter, entry.pages, locator]
        .filter(Boolean)
        .join(' ');
      const courtYear = [entry.court, entry.year].filter(Boolean).join(' ');
      const tail = courtYear ? ` (${courtYear})` : '';
      return citePart
        ? `${entry.title}, ${citePart}${tail}`
        : `${entry.title}${tail}`;
    }
    const author = formatShortAuthorName(entry.authors, style, entry.title);
    const locPart = locator ? ` ${locator}` : '';
    return `${author}, ${entry.title}${locPart} (${yearStr})`;
  }

  const author = formatShortAuthorName(entry.authors, style, entry.title);
  if (style === 'chicago-author-date') {
    if (form === 'narrative') {
      return `${author} (${yearStr}${loc})`;
    }
    return `${author} ${yearStr}${loc}`;
  }

  // APA 7th
  if (form === 'narrative') {
    return `${author} (${yearStr}${loc})`;
  }
  return `${author}, ${yearStr}${loc}`;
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
      items.push({ key, kind: 'collision', text: `?@${key} (collision)` });
    } else if (target) {
      items.push({
        key,
        kind: 'cross-ref',
        text: input.locator
          ? `${target.displayLabel}, ${input.locator}`
          : target.displayLabel,
      });
    } else if (bib) {
      items.push({
        key,
        kind: 'bibliography',
        text: formatEntryInline(bib, index, style, entryForm, input.locator),
      });
    } else {
      hasUnresolved = true;
      items.push({ key, kind: 'unresolved', text: `?@${key}` });
    }
  }

  const allBib =
    items.length > 0 && items.every((item) => item.kind === 'bibliography');
  const prefix = input.prefix ? `${input.prefix} ` : '';
  const suffix = input.suffix ? `; ${input.suffix}` : '';

  let text: string;
  if (allBib && style === 'ieee') {
    const nums = input.keys.map((k) => index.citationNumbers.get(k) ?? '?');
    const loc = input.locator ? `, ${input.locator}` : '';
    text = `[${prefix}${nums.join(', ')}${loc}${suffix}]`;
  } else if (allBib && (style === 'apa' || style === 'chicago-author-date')) {
    const firstItem = items[0];
    if (form === 'narrative' && items.length === 1 && firstItem) {
      text = `${prefix}${firstItem.text}${input.suffix ? ` (${input.suffix})` : ''}`;
    } else {
      text = `(${prefix}${items.map((it) => it.text).join('; ')}${suffix})`;
    }
  } else {
    text = `${prefix}${items.map((it) => it.text).join('; ')}${input.suffix ? ` ${input.suffix}` : ''}`;
  }

  return { hasCollision, hasUnresolved, items, text };
}

function formatFullAuthorApa(author: CslAuthor): string {
  if (author.literal) return author.literal;
  const initials = (author.given ?? '')
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}.`)
    .join(' ');
  if (author.family && initials) return `${author.family}, ${initials}`;
  return author.family ?? author.given ?? 'Unknown';
}

function formatFullAuthorPlain(author: CslAuthor): string {
  if (author.literal) return author.literal;
  if (author.given && author.family) return `${author.given} ${author.family}`;
  return author.family ?? author.given ?? 'Unknown';
}

function formatBibliographyLine(
  entry: BibliographyEntry,
  citationNumber: number,
  index: DocumentCitationIndex,
  style: CitationStyleId
): string {
  const suffix = index.disambiguationSuffixes.get(entry.id) ?? '';
  const year = entry.year ? `${entry.year}${suffix}` : 'n.d.';
  const doiTail = entry.doi ? ` https://doi.org/${entry.doi}` : '';

  if (style === 'ieee') {
    const authors = entry.authors.map(formatFullAuthorPlain).join(', ');
    const venue = entry.containerTitle ? `, ${entry.containerTitle}` : '';
    const vol = entry.volume ? `, vol. ${entry.volume}` : '';
    const iss = entry.issue ? `, no. ${entry.issue}` : '';
    const pgs = entry.pages ? `, pp. ${entry.pages}` : '';
    return `[${citationNumber}] ${authors ? `${authors}, ` : ''}"${entry.title}"${venue}${vol}${iss}${pgs}, ${year}.${doiTail}`;
  }

  if (style === 'bluebook') {
    if (entry.type === 'case') {
      const reporter = [entry.volume, entry.reporter, entry.pages]
        .filter(Boolean)
        .join(' ');
      const courtYear = [entry.court, entry.year].filter(Boolean).join(' ');
      const docket = entry.docket ? `, No. ${entry.docket}` : '';
      return `${entry.title}${docket}${reporter ? `, ${reporter}` : ''}${courtYear ? ` (${courtYear})` : ''}.`;
    }
    const authors = entry.authors.map(formatFullAuthorPlain).join(' & ');
    const venue = [entry.volume, entry.containerTitle, entry.pages]
      .filter(Boolean)
      .join(' ');
    const jur = [entry.jurisdiction, entry.year].filter(Boolean).join(' ');
    return `${authors ? `${authors}, ` : ''}${entry.title}${venue ? `, ${venue}` : ''}${jur ? ` (${jur})` : ''}.${doiTail}`;
  }

  if (style === 'chicago-author-date') {
    const authors = entry.authors.map(formatFullAuthorPlain).join(', ');
    const venue = entry.containerTitle ? ` ${entry.containerTitle}` : '';
    const volIss = entry.volume
      ? ` ${entry.volume}${entry.issue ? ` (${entry.issue})` : ''}`
      : '';
    const pgs = entry.pages ? `: ${entry.pages}` : '';
    const pub =
      !entry.containerTitle && entry.publisher
        ? ` ${entry.place ? `${entry.place}: ` : ''}${entry.publisher}.`
        : '.';
    return `${authors ? `${authors}. ` : ''}${year}. "${entry.title}."${venue}${volIss}${pgs}${pub}${doiTail}`.replace(
      /(?<!\.)\.\.(?!\.)/g,
      '.'
    );
  }

  // APA 7th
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
  const venue = entry.containerTitle ? ` ${entry.containerTitle}` : '';
  const vol = entry.volume
    ? `, ${entry.volume}${entry.issue ? `(${entry.issue})` : ''}`
    : '';
  const pgs = entry.pages ? `, ${entry.pages}` : '';
  const pub =
    !entry.containerTitle && entry.publisher ? ` ${entry.publisher}.` : '.';
  return `${authors ? `${authors} ` : ''}(${year}). ${entry.title}.${venue}${vol}${pgs}${pub}${doiTail}`.replace(
    /(?<!\.)\.\.(?!\.)/g,
    '.'
  );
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
    out.push({
      citationNumber,
      entry,
      id,
      text: formatBibliographyLine(entry, citationNumber, index, style),
    });
  }
  return out;
}
