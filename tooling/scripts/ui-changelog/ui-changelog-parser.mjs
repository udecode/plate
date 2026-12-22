import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

const require = createRequire(import.meta.url);
let parseExpressionFn;
const getParseExpression = () => {
  if (!parseExpressionFn) {
    ({ parseExpression: parseExpressionFn } = require('@babel/parser'));
  }
  return parseExpressionFn;
};

export const DEFAULT_SOURCE = 'apps/www/src/registry/changelog/entries';
export const DEFAULT_OUT_DIR = 'apps/www/src/registry/changelog';
export const DEFAULT_REGISTRY_ROOT = 'apps/www/src/registry';
export const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const REGISTRY_CHANGELOG_ENTRY_ID_PATTERN =
  /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/;
export const REGISTRY_CHANGELOG_KIND_VALUES = new Set([
  'behavior',
  'fix',
  'new',
  'remove',
  'rename',
  'wiring',
]);

const BACKTICK_ID_PATTERN = /`([^`]+)`/g;
const BOLD_MARKER_PATTERN = /\*\*/g;
const COMPONENT_PATH_PATTERN = /[^a-z0-9-]/g;
const CODE_IDENTIFIER_PATTERN = /^[a-z0-9_-]+$/i;
const DETAIL_MARKER_PATTERN = /^-\s+/;
const ENTRY_METADATA_PATTERN = /^<!--\s*entry:\s*(\{.*\})\s*-->\s*$/;
const FRONTMATTER_PATTERN = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;
const FRONTMATTER_NUMBER_PATTERN = /^-?\d+(?:\.\d+)?$/;
const HEADING_PATTERN = /^#{2,3}\s/;
const INLINE_CODE_PATTERN = /`[^`]+`/g;
const MIGRATION_NOTE_PATTERN =
  /^(set|use|register|map|rename|drop|remove|replace|move|export|import)\b/i;
const MULTIPLE_DASHES_PATTERN = /-+/g;
const REGEXP_SPECIAL_PATTERN = /[.*+?^${}()|[\]\\]/g;
const REGISTRY_ID_PATTERN = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;
const SENTENCE_PATTERN = /[^.!?]+[.!?]?/g;
const TOP_LEVEL_ITEM_MARKER_PATTERN = /^- /;
const WHITESPACE_PATTERN = /\s+/g;

const KIND_RULES = [
  ['new', /\(new\)|\bnew\b|^add(?:ed)?\b/],
  ['rename', /\brename(?:d)?\b/],
  ['fix', /\bfix(?:ed|es)?\b/],
  ['remove', /\b(drop|remove|removed)\b/],
  ['wiring', /\b(register|map|wire|re-export|export)\b/],
];

const STOP_WORDS = new Set([
  'a',
  'add',
  'and',
  'as',
  'component',
  'for',
  'hide',
  'in',
  'it',
  'new',
  'of',
  'on',
  'only',
  'or',
  'read',
  'rendering',
  'selected',
  'set',
  'show',
  'static',
  'the',
  'to',
  'use',
  'with',
]);

const ITEM_SLUG_SUFFIX_WORDS = new Set([
  'base',
  'button',
  'classic',
  'demo',
  'kit',
  'node',
  'static',
]);

export function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

export function escapeRegExp(value) {
  return value.replace(REGEXP_SPECIAL_PATTERN, '\\$&');
}

export function relativePath(filePath, cwd = process.cwd()) {
  return path.relative(cwd, filePath).replaceAll(path.sep, '/');
}

export function sanitizeFileSegment(value) {
  return value
    .replace(COMPONENT_PATH_PATTERN, '-')
    .replace(MULTIPLE_DASHES_PATTERN, '-');
}

export function listFiles(root) {
  if (!fs.existsSync(root)) return [];

  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const filePath = path.join(root, entry.name);

    if (entry.isDirectory()) return listFiles(filePath);

    return entry.isFile() ? [filePath] : [];
  });
}

const stripMarkdown = (value) =>
  value
    .replace(BOLD_MARKER_PATTERN, '')
    .replace(WHITESPACE_PATTERN, ' ')
    .trim();

const tokenizeSlug = (value) => {
  const normalized = stripMarkdown(value)
    .replace(INLINE_CODE_PATTERN, ' ')
    .toLowerCase();

  return unique(sanitizeFileSegment(normalized).split('-')).filter(Boolean);
};

const getItemSlugTokens = (items) => {
  const firstTokens = tokenizeSlug(items[0] ?? '');
  const trimmed = firstTokens.filter(
    (token) => !ITEM_SLUG_SUFFIX_WORDS.has(token)
  );

  return trimmed.length > 0 ? trimmed : firstTokens;
};

const getInlineCodeSlugTokens = (value) =>
  unique(
    [...value.matchAll(BACKTICK_ID_PATTERN)]
      .map((match) => match[1].trim())
      .filter((token) => CODE_IDENTIFIER_PATTERN.test(token))
      .filter((token) => token.includes('-') || token.includes('_'))
      .flatMap(tokenizeSlug)
  );

const formatEventSlug = (row) => {
  const itemTokens = getItemSlugTokens(row.items);
  const itemTokenSet = new Set(itemTokens);
  const keepToken = (token) =>
    !STOP_WORDS.has(token) && !itemTokenSet.has(token);
  const summaryTokens = tokenizeSlug(row.summary).filter(keepToken).slice(0, 4);
  const codeTokens = getInlineCodeSlugTokens(row.summary)
    .filter(keepToken)
    .slice(0, 2);
  const tokens = [...itemTokens, ...summaryTokens, ...codeTokens].slice(0, 8);

  return tokens.length > 0 ? tokens.join('-') : 'entry';
};

export function formatSourceId(row) {
  const release = row.release.entry.replaceAll('.', '-');
  const hash = createHash('sha1')
    .update(
      JSON.stringify({
        date: row.date,
        details: row.details,
        items: row.items,
        prefix: row.prefix,
        release: row.release.entry,
        summary: row.summary,
      })
    )
    .digest('hex')
    .slice(0, 8);

  return `${row.date}-${release}-${formatEventSlug(row)}-${hash}`;
}

const formatEntryFileRowId = ({ date, items, summary }) => {
  const hash = createHash('sha1')
    .update(JSON.stringify({ date, items, summary }))
    .digest('hex')
    .slice(0, 8);

  return `${date}-${formatEventSlug({ items, summary })}-${hash}`;
};

export function inferKind(row) {
  const text = `${row.prefix} ${row.summary}`.toLowerCase();

  return (
    KIND_RULES.find(([, pattern]) => pattern.test(text))?.[0] ?? 'behavior'
  );
}

export function inferMigrationNotes(row) {
  const sentences = [row.summary, ...row.details]
    .flatMap((line) => line.match(SENTENCE_PATTERN) ?? [])
    .map((line) => line.trim())
    .filter(Boolean);

  return unique(
    sentences.filter((sentence) =>
      MIGRATION_NOTE_PATTERN.test(stripMarkdown(sentence))
    )
  );
}

const isLikelyRegistryId = (value) => REGISTRY_ID_PATTERN.test(value);

const extractRegistryItemNames = (value) => {
  const backtickIds = [...value.matchAll(BACKTICK_ID_PATTERN)]
    .map((match) => match[1].trim())
    .filter(isLikelyRegistryId);

  if (backtickIds.length > 0) return unique(backtickIds);
  const plain = stripMarkdown(value);

  return isLikelyRegistryId(plain) && plain.includes('-') ? [plain] : [];
};

const parseItemLines = (lines, release, row, line) => {
  const firstLine = lines[0].replace(TOP_LEVEL_ITEM_MARKER_PATTERN, '').trim();
  const colonIndex = firstLine.indexOf(':');
  const prefix = colonIndex === -1 ? firstLine : firstLine.slice(0, colonIndex);
  const summary =
    colonIndex === -1 ? '' : firstLine.slice(colonIndex + 1).trim();
  const details = lines
    .slice(1)
    .map((detail) => detail.trim())
    .filter(Boolean)
    .map((detail) => detail.replace(DETAIL_MARKER_PATTERN, '').trim());
  const items = unique([
    ...extractRegistryItemNames(prefix),
    ...details.flatMap((detail) =>
      extractRegistryItemNames(detail.split(':', 1)[0])
    ),
  ]);

  return {
    date: release?.date,
    details,
    items,
    line,
    prefix,
    provenanceCommit: null,
    release,
    row,
    sourceId: null,
    summary: stripMarkdown(summary),
  };
};

const frontmatterExpressionToValue = (node) => {
  if (
    node.type === 'StringLiteral' ||
    node.type === 'NumericLiteral' ||
    node.type === 'BooleanLiteral'
  ) {
    return node.value;
  }
  if (node.type === 'NullLiteral') return null;
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    const value = frontmatterExpressionToValue(node.argument);

    if (typeof value === 'number') return -value;
  }
  if (node.type === 'ArrayExpression') {
    return node.elements.map((element) => {
      if (!element || element.type === 'SpreadElement') {
        throw new Error('Frontmatter arrays must contain plain values');
      }

      return frontmatterExpressionToValue(element);
    });
  }
  if (node.type === 'ObjectExpression') {
    return Object.fromEntries(
      node.properties.map((property) => {
        if (property.type !== 'ObjectProperty' || property.computed) {
          throw new Error('Frontmatter objects must contain plain properties');
        }
        const key =
          property.key.type === 'Identifier'
            ? property.key.name
            : frontmatterExpressionToValue(property.key);

        return [key, frontmatterExpressionToValue(property.value)];
      })
    );
  }

  throw new Error(`Unsupported frontmatter value: ${node.type}`);
};

const parseFrontmatterValue = (value, filePath, key) => {
  const trimmed = value.trim();

  if (trimmed === '') return '';
  if (
    trimmed === 'true' ||
    trimmed === 'false' ||
    trimmed === 'null' ||
    trimmed.startsWith('"') ||
    trimmed.startsWith("'") ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    FRONTMATTER_NUMBER_PATTERN.test(trimmed)
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      try {
        return frontmatterExpressionToValue(getParseExpression()(trimmed));
      } catch (error) {
        throw new Error(
          `Invalid frontmatter value for ${key} in ${filePath}: ${error.message}`,
          { cause: error }
        );
      }
    }
  }

  return trimmed;
};

const parseFrontmatter = (content, filePath) => {
  const normalizedContent = content.replaceAll('\r\n', '\n');
  const match = normalizedContent.match(FRONTMATTER_PATTERN);

  if (!match) throw new Error(`${filePath} must start with frontmatter`);

  const bodyStartIndex = normalizedContent.length - match[2].length;
  const bodyLineOffset =
    normalizedContent.slice(0, bodyStartIndex).split('\n').length - 1;
  const data = {};
  let currentKey;
  let currentValue = [];

  const flushValue = () => {
    if (!currentKey) return;
    data[currentKey] = parseFrontmatterValue(
      currentValue.join('\n'),
      filePath,
      currentKey
    );
  };

  for (const line of match[1].split('\n')) {
    if (!line.trim()) continue;
    if (/^\s/u.test(line)) {
      if (!currentKey) {
        throw new Error(`Invalid frontmatter line in ${filePath}: ${line}`);
      }
      currentValue.push(line);
      continue;
    }

    const colonIndex = line.indexOf(':');

    if (colonIndex === -1) {
      throw new Error(`Invalid frontmatter line in ${filePath}: ${line}`);
    }
    flushValue();
    currentKey = line.slice(0, colonIndex).trim();
    currentValue = [line.slice(colonIndex + 1)];
  }
  flushValue();

  return { body: match[2], bodyLineOffset, data };
};

const parseEntryMetadata = (line, filePath) => {
  const raw = line.match(ENTRY_METADATA_PATTERN)?.[1];

  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Invalid entry metadata JSON in ${filePath}: ${error.message}`,
      { cause: error }
    );
  }
};

const parseEntryBodyRows = (body, source) => {
  const lines = body.replaceAll('\r\n', '\n').split('\n');
  const rows = [];
  let nextEntryMetadata = null;
  let row = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const metadata = parseEntryMetadata(line, source.path);

    if (metadata) {
      nextEntryMetadata = metadata;
      continue;
    }
    if (!line.startsWith('- ')) continue;

    const itemLines = [line];
    const startLine = source.bodyLineOffset + index + 1;
    let nextIndex = index + 1;

    while (
      nextIndex < lines.length &&
      !HEADING_PATTERN.test(lines[nextIndex]) &&
      !ENTRY_METADATA_PATTERN.test(lines[nextIndex]) &&
      !lines[nextIndex].startsWith('- ')
    ) {
      itemLines.push(lines[nextIndex]);
      nextIndex += 1;
    }

    row += 1;
    rows.push({
      ...parseItemLines(itemLines, source.legacyRelease, row, startLine),
      kind: nextEntryMetadata?.kind ?? null,
      migrationNotes: nextEntryMetadata?.migrationNotes ?? null,
      sourceId: nextEntryMetadata?.id ?? `${source.id}-${row}`,
      sourcePath: source.path,
    });
    nextEntryMetadata = null;
    index = nextIndex - 1;
  }

  return rows;
};

const assertEntrySource = (value, filePath, key) => {
  if (value === undefined || value === null || value === '') {
    throw new Error(`${filePath} frontmatter is missing ${key}`);
  }

  return value;
};

const parseRegistryChangelogEntryFile = (filePath) => {
  const content = fs.readFileSync(filePath, 'utf-8');
  const { body, bodyLineOffset, data } = parseFrontmatter(content, filePath);
  const id = assertEntrySource(data.id, filePath, 'id');
  const date = assertEntrySource(data.date, filePath, 'date');
  const relativeSourcePath = relativePath(filePath);
  const legacyRelease = data.legacyRelease ?? {
    date,
    entry: data.legacyEntry ?? id,
    section: data.legacySection ?? null,
  };
  const rows = parseEntryBodyRows(body, {
    bodyLineOffset,
    id,
    legacyRelease,
    path: relativeSourcePath,
  });

  if (rows.length === 0) {
    throw new Error(`${filePath} must contain at least one changelog row`);
  }

  return {
    change: data.change ?? { type: 'source', date, commits: [] },
    date,
    diagnostics: data.diagnostics ?? [],
    id,
    kind: data.kind ?? null,
    legacyRelease,
    release: data.release ?? { status: 'unresolved' },
    rows,
    sourcePath: relativeSourcePath,
    status: data.status ?? 'draft',
    summary: data.summary ?? null,
  };
};

export function parseRegistryChangelogEntryFiles(sourceDir) {
  if (!fs.existsSync(sourceDir)) return [];

  return listFiles(sourceDir)
    .filter((filePath) => filePath.endsWith('.mdx'))
    .sort()
    .map(parseRegistryChangelogEntryFile);
}

export function createRegistryChangelogEntrySource({
  date,
  id,
  items,
  kind = 'behavior',
  sourceDir = DEFAULT_SOURCE,
  summary,
}) {
  const entryDate = date ?? id.slice(0, 10);
  const itemList = Array.isArray(items)
    ? items
    : unique(
        items
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      );

  if (itemList.length === 0) {
    throw new Error('--items must include at least one registry item id');
  }
  for (const item of itemList) {
    if (!isLikelyRegistryId(item)) {
      throw new Error(`Invalid registry item id: ${item}`);
    }
  }

  const targetPath = path.join(sourceDir, `${id}.mdx`);

  if (fs.existsSync(targetPath)) {
    throw new Error(`Registry changelog entry already exists: ${targetPath}`);
  }

  const rowId = formatEntryFileRowId({
    date: entryDate,
    items: itemList,
    summary,
  });
  const itemLabel = itemList.map((item) => `**\`${item}\`**`).join(', ');
  const content = `---
id: ${id}
date: ${entryDate}
status: draft
kind: ${kind}
summary: ${JSON.stringify(summary)}
change: ${JSON.stringify({ type: 'source', date: entryDate, commits: [] })}
release: ${JSON.stringify({ status: 'unresolved' })}
diagnostics: []
---
<!-- entry: ${JSON.stringify({ id: rowId, kind, migrationNotes: [] })} -->
- ${itemLabel}: ${summary}
`;

  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(targetPath, content);

  return targetPath;
}
