import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from '@typescript/typescript6';

export type SpecEvidenceItem = {
  id: string;
  text: string;
};

export type SpecEvidenceGroup = {
  items: SpecEvidenceItem[];
  title: string;
};

export type SpecEvidenceDomain = {
  count: number;
  groups: SpecEvidenceGroup[];
};

export type SpecEvidenceManifest = {
  schemaVersion: 1;
  specs: Record<string, SpecEvidenceDomain>;
};

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appRoot, '../..');
const outputPath = join(appRoot, 'src/generated/spec-evidence-manifest.json');
const args = new Set(process.argv.slice(2));

const TEST_FILE_REGEX = /\.(?:spec|test)\.(?:ts|tsx)$/;
const EDIT_ID_REGEX = /\[(EDIT-[A-Z0-9-]+)\]/g;
const CONTRACT_ID_REGEX = /\[([A-Z][A-Z0-9-]{1,15}-\d{2,4})\]/g;
const BRACKET_TAG_REGEX =
  /\s*\[(?:EDIT-[A-Z0-9-]+|[A-Z][A-Z0-9-]{1,15}-\d{2,4}|plate-private#\d+|plate#\d+|#\d+)\]/gi;
const TEMPLATE_PARAM_SENTINEL = '__TEMPLATE_PARAM__';
const PARAM_SUFFIX_REGEX =
  /\s*\((?:[^()]*?(?:%[sdifjoO]|\$[A-Za-z0-9_]+|__TEMPLATE_PARAM__)[^()]*?)\)\s*$/g;
const INLINE_TEMPLATE_UNIT_REGEX =
  /(?:\s+(?:at|on|in|for))?\s*__TEMPLATE_PARAM__(?:px|em|rem|ms|%)\b/gi;
const INLINE_PARAM_REGEX = /\s*,?\s*with\s+%[sdifjoO]\b/gi;
const MULTI_SPACE_REGEX = /\s+/g;

const DOMAIN_PREFIX_MAP: Array<[string, string]> = [
  ['EDIT-PROFILE-AUTOFMT-', 'autoformat'],
  ['EDIT-AUTOFMT-', 'autoformat'],
  ['EDIT-PROFILE-MATH-', 'math'],
  ['EDIT-MATH-', 'math'],
  ['EDIT-TABLE-', 'table'],
  ['EDIT-LIST-', 'list'],
  ['EDIT-TASK-', 'list'],
  ['EDIT-DETAILS-', 'details'],
  ['EDIT-BQ-', 'blockquote'],
  ['EDIT-CB-', 'code-block'],
  ['EDIT-FOOTNOTE-', 'footnote'],
  ['EDIT-LINK-', 'link'],
  ['EDIT-MARKDOWN-', 'markdown'],
  ['EDIT-MD-', 'markdown'],
  ['EDIT-H-', 'heading'],
  ['EDIT-P-', 'paragraph'],
  ['EDIT-CAPTION-', 'caption'],
  ['EDIT-MEDIA-', 'media'],
  ['EDIT-IMG-', 'media'],
  ['EDIT-SEL-', 'selection'],
  ['EDIT-CLIPBOARD-', 'clipboard'],
  ['EDIT-SUGGESTION-', 'suggestion'],
  ['EDIT-MENTION-', 'mention'],
  ['EDIT-HR-', 'horizontal-rule'],
  ['EDIT-CALLOUT-', 'callout'],
  ['EDIT-DND-', 'dnd'],
  ['EDIT-GLOBAL-', 'core'],
];

const IGNORED_DIRS = new Set([
  '.next',
  '.source',
  '.source-async',
  '.source-dev',
  '.turbo',
  'dist',
  'node_modules',
  'test-results',
]);

function walkTestFiles(dir: string, out: string[] = []): string[] {
  let entries: string[];

  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry)) continue;

    const fullPath = join(dir, entry);
    let stat: ReturnType<typeof statSync>;

    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }

    if (stat.isDirectory()) {
      walkTestFiles(fullPath, out);
    } else if (
      TEST_FILE_REGEX.test(entry) ||
      (relative(repoRoot, fullPath)
        .replaceAll('\\', '/')
        .startsWith('apps/www/tests/browser/suites/') &&
        (entry.endsWith('.ts') || entry.endsWith('.tsx')))
    ) {
      out.push(fullPath);
    }
  }

  return out;
}

type ScenarioContractLookup = {
  prefixToDomain: Map<string, string>;
  rowById: Map<string, { action: string; domain: string; expected: string }>;
};

function loadScenarioContractLookup(): ScenarioContractLookup {
  const prefixToDomain = new Map<string, string>();
  const rowById = new Map<
    string,
    { action: string; domain: string; expected: string }
  >();
  const dir = join(repoRoot, 'docs/editor-behavior/scenarios');

  let entries: string[];
  try {
    entries = readdirSync(dir)
      .filter((name) => name.endsWith('.md'))
      .sort();
  } catch {
    return { prefixToDomain, rowById };
  }

  for (const name of entries) {
    const raw = readFileSync(join(dir, name), 'utf-8');
    const fm = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    if (!fm) continue;

    const fields: Record<string, string> = {};
    for (const line of fm[1].split('\n')) {
      const m = line.match(/^([\w-]+):\s*(.*)$/);
      if (m) fields[m[1]] = m[2].trim();
    }

    const prefix = fields['id-prefix'];
    const app = fields.app?.toLowerCase();
    // Keep internal template app-shell contracts out of public Plate plugin docs.
    if (!prefix || app === 'space' || app === 'paper' || app === 'agent') {
      continue;
    }

    const domain = fields['spec-domain'] || fields.feature;
    if (!domain) continue;
    prefixToDomain.set(prefix, domain);

    for (const line of fm[2].split('\n')) {
      if (!line.startsWith('|')) continue;
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.length < 3) continue;
      const [id, action, expected] = cells;
      if (id.startsWith(`${prefix}-`)) {
        rowById.set(id, { action, domain, expected });
      }
    }
  }

  return { prefixToDomain, rowById };
}

function mapSpecIdToDomain(
  specId: string,
  contracts: ScenarioContractLookup
): string | null {
  for (const [prefix, domain] of DOMAIN_PREFIX_MAP) {
    if (specId.startsWith(prefix)) return domain;
  }

  const row = contracts.rowById.get(specId);
  if (row) return row.domain;

  const contractPrefix = specId.replace(/-\d+$/, '');
  return contracts.prefixToDomain.get(contractPrefix) ?? null;
}

function readStaticString(node: ts.Expression | undefined): string | null {
  if (!node) return null;

  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }

  if (ts.isTemplateExpression(node)) {
    const parts = [node.head.text];

    for (const span of node.templateSpans) {
      parts.push(TEMPLATE_PARAM_SENTINEL, span.literal.text);
    }

    return parts.join('');
  }

  return null;
}

const KEBAB_SLUG_TITLE_REGEX = /^(?:[a-z0-9-]+:)?[a-z0-9]+(?:-[a-z0-9]+)+$/;

function cleanTitle(raw: string): string {
  let cleaned = raw
    .replace(BRACKET_TAG_REGEX, '')
    .replace(PARAM_SUFFIX_REGEX, '')
    .replace(INLINE_TEMPLATE_UNIT_REGEX, '')
    .replaceAll(TEMPLATE_PARAM_SENTINEL, '')
    .replace(INLINE_PARAM_REGEX, '')
    .replace(MULTI_SPACE_REGEX, ' ')
    .trim();

  if (!cleaned) return '';

  if (KEBAB_SLUG_TITLE_REGEX.test(cleaned)) {
    const colonIndex = cleaned.indexOf(':');
    const slugBody =
      colonIndex === -1 ? cleaned : cleaned.slice(colonIndex + 1);
    cleaned = slugBody.replaceAll('-', ' ');
  }

  return cleaned[0].toUpperCase() + cleaned.slice(1);
}

function cleanGroupTitle(stack: string[]): string {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const candidate = stack[i]
      .replace(BRACKET_TAG_REGEX, '')
      .replace(PARAM_SUFFIX_REGEX, '')
      .replace(INLINE_TEMPLATE_UNIT_REGEX, '')
      .replaceAll(TEMPLATE_PARAM_SENTINEL, '')
      .replace(MULTI_SPACE_REGEX, ' ')
      .trim();

    if (
      candidate &&
      !candidate.startsWith('Base') &&
      !candidate.endsWith('Plugin') &&
      candidate.length <= 64
    ) {
      return candidate[0].toUpperCase() + candidate.slice(1);
    }
  }

  return 'Verified behavior';
}

function getCallKind(
  expression: ts.Expression
): 'describe' | 'test' | 'testEach' | null {
  if (ts.isIdentifier(expression)) {
    if (expression.text === 'describe') return 'describe';
    if (
      expression.text === 'it' ||
      expression.text === 'test' ||
      expression.text === 'demoTest'
    ) {
      return 'test';
    }
  }

  if (ts.isPropertyAccessExpression(expression)) {
    const obj = expression.expression;
    const prop = expression.name.text;

    if (ts.isIdentifier(obj)) {
      if (obj.text === 'test' && prop === 'describe') return 'describe';
      if (
        (obj.text === 'describe' && (prop === 'skip' || prop === 'only')) ||
        (obj.text === 'test' && prop === 'describe')
      ) {
        return 'describe';
      }
      if (
        (obj.text === 'it' || obj.text === 'test') &&
        (prop === 'only' || prop === 'skip' || prop === 'concurrent')
      ) {
        return 'test';
      }
    }
  }

  if (ts.isCallExpression(expression)) {
    const inner = expression.expression;

    if (
      ts.isPropertyAccessExpression(inner) &&
      ts.isIdentifier(inner.expression) &&
      (inner.expression.text === 'it' || inner.expression.text === 'test') &&
      inner.name.text === 'each'
    ) {
      return 'testEach';
    }
  }

  if (ts.isTaggedTemplateExpression(expression)) {
    const { tag } = expression;

    if (
      ts.isPropertyAccessExpression(tag) &&
      ts.isIdentifier(tag.expression) &&
      (tag.expression.text === 'it' || tag.expression.text === 'test') &&
      tag.name.text === 'each'
    ) {
      return 'testEach';
    }
  }

  return null;
}

function buildManifest(): SpecEvidenceManifest {
  const contracts = loadScenarioContractLookup();
  const roots = [
    join(repoRoot, 'packages/platejs/src'),
    join(repoRoot, 'apps/www/tests'),
  ];

  const files = roots.flatMap((root) => walkTestFiles(root)).sort();

  const domainGroups = new Map<string, Map<string, SpecEvidenceItem[]>>();
  const seenKeys = new Set<string>();

  for (const filePath of files) {
    const content = readFileSync(filePath, 'utf-8');

    const hasEditTag = content.includes('[EDIT-');
    const hasContractTag =
      contracts.prefixToDomain.size > 0 && content.includes('[');
    if (!hasEditTag && !hasContractTag) continue;

    const sourceFile = ts.createSourceFile(
      filePath,
      content,
      ts.ScriptTarget.Latest,
      true,
      filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );

    const describeStack: string[] = [];

    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const kind = getCallKind(node.expression);

        if (kind === 'describe') {
          const title = readStaticString(node.arguments[0]);

          if (title) describeStack.push(title);
          ts.forEachChild(node, visit);
          if (title) describeStack.pop();

          return;
        }

        if (kind === 'test' || kind === 'testEach') {
          const rawTitle = readStaticString(node.arguments[0]);

          if (rawTitle?.includes('[')) {
            const editIds = [...rawTitle.matchAll(EDIT_ID_REGEX)].map(
              (match) => match[1]
            );
            const contractIds = [...rawTitle.matchAll(CONTRACT_ID_REGEX)]
              .map((match) => match[1])
              .filter(
                (id) => !id.startsWith('EDIT-') && contracts.rowById.has(id)
              );
            const ids = [...new Set([...editIds, ...contractIds])];
            const text = cleanTitle(rawTitle);

            if (text && ids.length > 0) {
              const groupTitle = cleanGroupTitle(describeStack);

              for (const id of ids) {
                const domain = mapSpecIdToDomain(id, contracts);

                if (!domain) continue;

                const dedupeKey = `${domain}::${text.toLowerCase()}`;

                if (seenKeys.has(dedupeKey)) continue;

                seenKeys.add(dedupeKey);

                let groups = domainGroups.get(domain);

                if (!groups) {
                  groups = new Map();
                  domainGroups.set(domain, groups);
                }

                let list = groups.get(groupTitle);

                if (!list) {
                  list = [];
                  groups.set(groupTitle, list);
                }

                list.push({ id, text });
              }
            }
          }
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
  }

  const specs: Record<string, SpecEvidenceDomain> = {};

  for (const domain of [...domainGroups.keys()].sort()) {
    const groupsMap = domainGroups.get(domain);

    if (!groupsMap) continue;

    const groups: SpecEvidenceGroup[] = [...groupsMap.entries()]
      .map(([title, items]) => ({
        items: items.sort((a, b) => a.text.localeCompare(b.text)),
        title,
      }))
      .sort((a, b) => a.title.localeCompare(b.title));

    const count = groups.reduce((sum, group) => sum + group.items.length, 0);

    specs[domain] = { count, groups };
  }

  return {
    schemaVersion: 1,
    specs,
  };
}

const manifest = buildManifest();
const serialized = `${JSON.stringify(manifest, null, 2)}\n`;

if (args.has('--check')) {
  let existing = '';

  try {
    existing = readFileSync(outputPath, 'utf-8');
  } catch {
    console.error(
      `Missing ${relative(repoRoot, outputPath)}. Run pnpm --filter www spec-evidence.`
    );
    process.exit(1);
  }

  if (existing !== serialized) {
    console.error(
      `${relative(repoRoot, outputPath)} is out of date. Run pnpm --filter www spec-evidence.`
    );
    process.exit(1);
  }

  console.info(
    `Spec evidence manifest is up to date (${Object.keys(manifest.specs).length} domains).`
  );
} else {
  writeFileSync(outputPath, serialized, 'utf-8');
  const summary = Object.entries(manifest.specs)
    .map(([domain, data]) => `${domain}:${data.count}`)
    .join(', ');
  console.info(
    `Wrote ${relative(repoRoot, outputPath)} (${Object.keys(manifest.specs).length} domains: ${summary}).`
  );
}
