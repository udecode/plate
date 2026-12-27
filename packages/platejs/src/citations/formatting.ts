import {
  type BibliographyEntry,
  type CslAuthor,
  type CitationStyleId,
  type CitationForm,
  type DocumentCitationIndex,
  type FormattedBibliographyPart,
  type CitationClusterInput,
  type FormatCitationOptions,
  type FormattedCitationCluster,
  type FormattedCitationKey,
  compareCodePoints,
  type FormattedBibliographyEntry,
} from './citation-model';

function getPrimaryAuthorKey(entry: BibliographyEntry): string {
  const first = entry.authors[0];
  if (!first) return entry.title.slice(0, 24).toLowerCase();
  return (first.family ?? first.literal ?? first.given ?? '').toLowerCase();
}

export function formatShortAuthorName(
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
