import {
  type BasesFilterNode,
  type BasesViewType,
  formatScaledDecimal,
  type FormulaDependency,
  type FormulaLimits,
  type FormulaScalar,
  type FrontmatterBlockInput,
  type FrontmatterRecordInput,
  isBlockedPropertyKey,
  isDecimalValue,
  type LedgerSummaryKind,
  MAX_YAML_BYTES,
  MAX_YAML_DEPTH,
  normalizeCanonicalScalar,
  parseDecimalToScaled,
  type RecordFieldValue,
  STRICT_DECIMAL_RE,
  type WorkspaceFileMeta,
  type WorkspaceRecord,
  type WorkspaceRecordResult,
} from './records-01';
import { extractFormulaDependencies, parseFormula } from './records-02';
import { readFileMetaProperty } from './records-03';

// --- Zero-Dep Bounded YAML & Basic TOML Parser ---

type YamlNode = Record<string, unknown> | boolean | null | string | unknown[];

function stripYamlInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (
      ch === '#' &&
      !inSingle &&
      !inDouble &&
      (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')
    ) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function findYamlKeySeparator(text: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === ':' && !inSingle && !inDouble) {
      const next = text[i + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        return i;
      }
    }
  }
  return -1;
}

function isSingleQuotedYamlLiteral(t: string): boolean {
  if (t.length < 2) return false;
  const quote = t[0];
  if ((quote !== '"' && quote !== "'") || t.at(-1) !== quote) return false;
  for (let i = 1; i < t.length - 1; i += 1) {
    const ch = t[i];
    if (quote === '"' && ch === '\\') {
      i += 1;
      if (i >= t.length - 1) return false;
      continue;
    }
    if (quote === "'" && ch === "'" && t[i + 1] === "'") {
      i += 1;
      continue;
    }
    if (ch === quote) return false;
  }
  return true;
}

function unquoteYamlString(raw: string): string {
  const t = raw.trim();
  if (!isSingleQuotedYamlLiteral(t)) return t;
  if (t.startsWith('"')) {
    return t.slice(1, -1).replace(/\\([\\"nrt])/g, (_match, esc: string) => {
      switch (esc) {
        case 'n': {
          return '\n';
        }
        case 'r': {
          return '\r';
        }
        case 't': {
          return '\t';
        }
        default: {
          return esc;
        }
      }
    });
  }
  return t.slice(1, -1).replaceAll("''", "'");
}

const UTF8_ENCODER = new TextEncoder();

function utf8ByteLen(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

function parseYamlFlowArray(
  raw: string,
  depth = 0,
  diagnostics?: string[]
): unknown[] {
  if (depth > MAX_YAML_DEPTH) {
    diagnostics?.push(`YAML flow nesting exceeds ${MAX_YAML_DEPTH}`);
    return [];
  }
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const items: unknown[] = [];
  let inSingle = false;
  let inDouble = false;
  let bracketDepth = 0;
  let braceDepth = 0;
  let start = 0;
  for (let i = 0; i <= inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '[') bracketDepth += 1;
      else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
      else if (ch === '{') braceDepth += 1;
      else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
    }
    if (
      (ch === ',' &&
        !inSingle &&
        !inDouble &&
        bracketDepth === 0 &&
        braceDepth === 0) ||
      i === inner.length
    ) {
      const seg = inner.slice(start, i).trim();
      if (seg) items.push(parseYamlScalar(seg, depth + 1, diagnostics));
      start = i + 1;
    }
  }
  return items;
}

function parseYamlFlowMap(
  raw: string,
  depth: number,
  diagnostics?: string[]
): Record<string, YamlNode> {
  const obj = Object.create(null) as Record<string, YamlNode>;
  if (depth > MAX_YAML_DEPTH) {
    diagnostics?.push(`YAML flow nesting exceeds max depth ${MAX_YAML_DEPTH}`);
    return obj;
  }
  const inner = raw.slice(1, -1).trim();
  if (!inner) return obj;
  let inSingle = false;
  let inDouble = false;
  let bracketDepth = 0;
  let braceDepth = 0;
  let start = 0;
  for (let i = 0; i <= inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '[') bracketDepth += 1;
      else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
      else if (ch === '{') braceDepth += 1;
      else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
    }
    if (
      (ch === ',' &&
        !inSingle &&
        !inDouble &&
        bracketDepth === 0 &&
        braceDepth === 0) ||
      i === inner.length
    ) {
      const seg = inner.slice(start, i).trim();
      start = i + 1;
      if (!seg) continue;
      const colonIdx = findYamlKeySeparator(seg);
      if (colonIdx <= 0) {
        diagnostics?.push(
          `Skipped unparseable flow-map entry: ${seg.slice(0, 40)}`
        );
        continue;
      }
      const key = unquoteYamlString(seg.slice(0, colonIdx));
      const valStr = seg.slice(colonIdx + 1).trim();
      if (isBlockedPropertyKey(key)) continue;
      obj[key] = parseYamlScalar(valStr, depth + 1, diagnostics);
    }
  }
  return obj;
}

function parseYamlScalar(
  raw: string,
  depth = 0,
  diagnostics?: string[]
): YamlNode {
  const t = raw.trim();
  if (!t || t === 'null' || t === '~') return null;
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (isSingleQuotedYamlLiteral(t)) {
    return unquoteYamlString(t);
  }
  if (t.startsWith('[') && t.endsWith(']')) {
    return parseYamlFlowArray(t, depth, diagnostics);
  }
  if (t.startsWith('{') && t.endsWith('}')) {
    return parseYamlFlowMap(t, depth, diagnostics);
  }
  if (STRICT_DECIMAL_RE.test(t)) {
    const scaled = parseDecimalToScaled(t);
    if (scaled !== null) {
      return {
        kind: 'decimal',
        value: formatScaledDecimal(scaled),
      };
    }
  }
  return t;
}

export function parseYamlDocument(
  source: string
): Readonly<{ diagnostics: string[]; value: Record<string, unknown> }> {
  const diagnostics: string[] = [];
  const root = Object.create(null) as Record<string, unknown>;
  if (utf8ByteLen(source) > MAX_YAML_BYTES) {
    diagnostics.push(`YAML input exceeds ${MAX_YAML_BYTES} byte limit`);
    return { diagnostics, value: root };
  }

  const rawLines = source
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split('\n');
  type LineEntry = Readonly<{ indent: number; raw: string; text: string }>;
  const lines: LineEntry[] = [];
  for (const rawLine of rawLines) {
    const cleaned = stripYamlInlineComment(rawLine);
    if (!cleaned.trim()) continue;
    let indent = 0;
    while (indent < cleaned.length && cleaned[indent] === ' ') indent += 1;
    lines.push({ indent, raw: rawLine, text: cleaned.slice(indent) });
  }

  let index = 0;

  const parseChildBlock = (parentIndent: number, depth: number): unknown => {
    if (index < lines.length) {
      const nextLine = lines[index];
      if (
        nextLine.indent === parentIndent &&
        (nextLine.text === '-' || nextLine.text.startsWith('- '))
      ) {
        return parseBlock(parentIndent, depth);
      }
    }
    return parseBlock(parentIndent + 1, depth);
  };

  const parseBlock = (minIndent: number, depth: number): unknown => {
    if (depth > MAX_YAML_DEPTH) {
      diagnostics.push(`YAML nesting exceeds max depth ${MAX_YAML_DEPTH}`);
      return Object.create(null);
    }
    if (index >= lines.length) return Object.create(null);
    const first = lines[index];
    if (first.indent < minIndent) return Object.create(null);

    if (first.text === '-' || first.text.startsWith('- ')) {
      const seqIndent = first.indent;
      const arr: unknown[] = [];
      while (index < lines.length) {
        const line = lines[index];
        if (line.indent < seqIndent) break;
        if (line.indent > seqIndent) {
          index += 1;
          continue;
        }
        if (!(line.text === '-' || line.text.startsWith('- '))) break;
        const rest = line.text.slice(1).trim();
        index += 1;
        if (!rest) {
          arr.push(parseBlock(seqIndent + 1, depth + 1));
          continue;
        }
        const colonIdx = findYamlKeySeparator(rest);
        if (colonIdx > 0) {
          const itemObj = Object.create(null) as Record<string, unknown>;
          const key = unquoteYamlString(rest.slice(0, colonIdx));
          const valStr = rest.slice(colonIdx + 1).trim();
          if (!isBlockedPropertyKey(key)) {
            if (!valStr) {
              itemObj[key] = parseChildBlock(seqIndent + 1, depth + 1);
            } else {
              itemObj[key] = parseYamlScalar(valStr, depth + 1, diagnostics);
            }
          }
          // Consume sibling map keys indented deeper than the `-` marker.
          while (index < lines.length && lines[index].indent > seqIndent) {
            const sub = lines[index];
            const subColon = findYamlKeySeparator(sub.text);
            if (subColon <= 0) break;
            const subKey = unquoteYamlString(sub.text.slice(0, subColon));
            const subVal = sub.text.slice(subColon + 1).trim();
            index += 1;
            if (isBlockedPropertyKey(subKey)) continue;
            if (!subVal) {
              itemObj[subKey] = parseChildBlock(sub.indent, depth + 1);
            } else {
              itemObj[subKey] = parseYamlScalar(subVal, depth + 1, diagnostics);
            }
          }
          arr.push(itemObj);
        } else {
          arr.push(parseYamlScalar(rest, depth + 1, diagnostics));
        }
      }
      return arr;
    }

    const mapIndent = first.indent;
    const obj = Object.create(null) as Record<string, unknown>;
    while (index < lines.length) {
      const line = lines[index];
      if (line.indent < mapIndent) break;
      if (line.indent > mapIndent) {
        index += 1;
        continue;
      }
      const colonIdx = findYamlKeySeparator(line.text);
      if (colonIdx <= 0) {
        diagnostics.push(
          `Skipped unparseable YAML line: ${line.text.slice(0, 40)}`
        );
        index += 1;
        continue;
      }
      const key = unquoteYamlString(line.text.slice(0, colonIdx));
      const valStr = line.text.slice(colonIdx + 1).trim();
      index += 1;
      if (isBlockedPropertyKey(key)) {
        if (!valStr) parseChildBlock(mapIndent, depth + 1);
        continue;
      }
      if (valStr === '|' || valStr === '>') {
        const blockLines: string[] = [];
        while (index < lines.length && lines[index].indent > mapIndent) {
          blockLines.push(lines[index].text);
          index += 1;
        }
        obj[key] = blockLines.join(valStr === '|' ? '\n' : ' ');
      } else if (!valStr) {
        obj[key] = parseChildBlock(mapIndent, depth + 1);
      } else {
        obj[key] = parseYamlScalar(valStr, depth + 1, diagnostics);
      }
    }
    return obj;
  };

  const parsed = parseBlock(0, 0);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return { diagnostics, value: parsed as Record<string, unknown> };
  }
  return { diagnostics, value: root };
}

function parseBasicTomlDocument(
  source: string
): Readonly<{ diagnostics: string[]; value: Record<string, unknown> }> {
  const diagnostics: string[] = [];
  const obj = Object.create(null) as Record<string, unknown>;
  if (utf8ByteLen(source) > MAX_YAML_BYTES) {
    diagnostics.push(`TOML frontmatter exceeds ${MAX_YAML_BYTES} byte limit`);
    return { diagnostics, value: obj };
  }
  const lines = source
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split('\n');
  for (const rawLine of lines) {
    const cleaned = stripYamlInlineComment(rawLine).trim();
    if (!cleaned) continue;
    if (cleaned.startsWith('[')) {
      diagnostics.push(
        `Unsupported TOML table header: ${cleaned.slice(0, 40)}`
      );
      continue;
    }
    const eqIdx = cleaned.indexOf('=');
    if (eqIdx <= 0) {
      diagnostics.push(`Unsupported TOML line: ${cleaned.slice(0, 40)}`);
      continue;
    }
    const key = unquoteYamlString(cleaned.slice(0, eqIdx));
    const valStr = cleaned.slice(eqIdx + 1).trim();
    if (isBlockedPropertyKey(key)) continue;
    obj[key] = parseYamlScalar(valStr, 0, diagnostics);
  }
  return { diagnostics, value: obj };
}

function extractRawFrontmatterFromMarkdown(
  markdown: string
): FrontmatterBlockInput | null {
  const source = markdown.startsWith('\uFEFF') ? markdown.slice(1) : markdown;
  const lines = source
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split('\n');
  const first = lines[0]?.trim();
  if (first !== '---' && first !== '+++') return null;
  const format: 'toml' | 'yaml' = first === '+++' ? 'toml' : 'yaml';
  const closeFence = format === 'toml' ? '+++' : '---';
  let endIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed === closeFence || (format === 'yaml' && trimmed === '...')) {
      endIndex = i;
      break;
    }
  }
  if (endIndex === -1) return null;
  return {
    format,
    value: lines.slice(1, endIndex).join('\n'),
  };
}

function toRecordFieldValue(value: unknown): RecordFieldValue {
  if (value === null || value === undefined) return null;
  if (isDecimalValue(value)) return value;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const scaled = parseDecimalToScaled(String(value));
    return scaled === null
      ? String(value)
      : { kind: 'decimal', value: formatScaledDecimal(scaled) };
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      isDecimalValue(item) ? item.value : String(item ?? '')
    );
  }
  return null;
}

/** Parses and validates frontmatter record from `input` for the records formula and workbook engine. */
export function parseFrontmatterRecord(
  input: FrontmatterRecordInput
): WorkspaceRecordResult {
  const block =
    input.frontmatter ??
    (input.markdown ? extractRawFrontmatterFromMarkdown(input.markdown) : null);

  let diagnostics: string[] = [];
  let rawObj: Record<string, unknown> = Object.create(null);

  if (block) {
    const parsed =
      block.format === 'toml'
        ? parseBasicTomlDocument(block.value)
        : parseYamlDocument(block.value);
    ({ diagnostics, value: rawObj } = parsed);
  }

  const properties: Record<string, RecordFieldValue> = {};
  for (const key of Object.keys(rawObj)) {
    if (isBlockedPropertyKey(key)) continue;
    properties[key] = toRecordFieldValue(rawObj[key]);
  }

  const rawPath = input.file?.path ?? input.id ?? 'untitled.md';
  const normalizedPath = rawPath.replace(/^\/+/, '');
  const lastSlash = normalizedPath.lastIndexOf('/');
  const folder =
    input.file?.folder ??
    (lastSlash === -1 ? '' : normalizedPath.slice(0, lastSlash));
  const baseName =
    input.file?.name ??
    (lastSlash === -1
      ? normalizedPath
      : normalizedPath.slice(lastSlash + 1)
    ).replace(/\.[^.]+$/, '');

  const tagsFromProps = Array.isArray(properties.tags)
    ? properties.tags
    : typeof properties.tag === 'string'
      ? [properties.tag]
      : [];

  const file: WorkspaceFileMeta = {
    backlinks: input.file?.backlinks ?? [],
    ext: input.file?.ext ?? 'md',
    folder,
    links: input.file?.links ?? [],
    mtime: input.file?.mtime,
    name: baseName,
    path: normalizedPath,
    tags: input.file?.tags ?? tagsFromProps,
  };

  return {
    diagnostics,
    record: {
      file,
      id: input.id ?? normalizedPath,
      properties,
    },
  };
}

// --- Obsidian Bases `.base` Parser & Evaluator ---

export function parseFilterNode(
  raw: unknown,
  diagnostics: string[],
  depth = 0
): BasesFilterNode | undefined {
  if (depth > MAX_YAML_DEPTH) {
    diagnostics.push('Filter nesting depth exceeded');
    return undefined;
  }
  if (typeof raw === 'string') {
    const parsed = parseFormula(raw);
    if (!parsed.ok) {
      diagnostics.push(`Invalid filter expression "${raw}": ${parsed.message}`);
    }
    return raw;
  }
  if (Array.isArray(raw)) {
    const children = raw
      .map((item) => parseFilterNode(item, diagnostics, depth + 1))
      .filter((item): item is BasesFilterNode => item !== undefined);
    return children.length > 0 ? { and: children } : undefined;
  }
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if (Array.isArray(rec.and)) {
      const children = rec.and
        .map((item) => parseFilterNode(item, diagnostics, depth + 1))
        .filter((item): item is BasesFilterNode => item !== undefined);
      return { and: children };
    }
    if (Array.isArray(rec.or)) {
      const children = rec.or
        .map((item) => parseFilterNode(item, diagnostics, depth + 1))
        .filter((item): item is BasesFilterNode => item !== undefined);
      return { or: children };
    }
    if (Array.isArray(rec.not)) {
      const children = rec.not
        .map((item) => parseFilterNode(item, diagnostics, depth + 1))
        .filter((item): item is BasesFilterNode => item !== undefined);
      return { not: children };
    }
    if (typeof rec.not === 'string') {
      return { not: [rec.not] };
    }
  }
  return undefined;
}

export const VALID_VIEW_TYPES = new Set<BasesViewType>([
  'board',
  'calendar',
  'cards',
  'chart',
  'gallery',
  'list',
  'pivot',
  'table',
  'timeline',
]);

export const VALID_SUMMARY_KINDS = new Set<LedgerSummaryKind>([
  'avg',
  'count',
  'max',
  'min',
  'sum',
]);

export function parsePositiveIntYaml(value: unknown): number | undefined {
  if (isDecimalValue(value)) {
    const parsed = Number.parseInt(value.value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  return undefined;
}

export function parseSummaryKindYaml(
  value: unknown
): LedgerSummaryKind | undefined {
  if (typeof value !== 'string') return undefined;
  const lower = value.trim().toLowerCase();
  if (lower === 'average' || lower === 'mean') return 'avg';
  return VALID_SUMMARY_KINDS.has(lower as LedgerSummaryKind)
    ? (lower as LedgerSummaryKind)
    : undefined;
}

export function parseStringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function parseStringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .filter((item): item is string => typeof item === 'string' && !!item.trim())
    .map((item) => item.trim());
  return out.length > 0 ? out : undefined;
}

/** Validates filter dependencies from `filter`, `limits` against safety and schema rules in the records formula and workbook engine. */
export function validateFilterDependencies(
  filter: BasesFilterNode | undefined,
  limits?: FormulaLimits
): Readonly<{ deps: readonly FormulaDependency[]; ok: boolean }> {
  if (!filter) return { deps: [], ok: true };
  const out: FormulaDependency[] = [];
  const seen = new Set<string>();
  let ok = true;
  const addAll = (deps: readonly FormulaDependency[]) => {
    for (const dep of deps) {
      const key = `${dep.kind}:${dep.sheet ?? ''}:${dep.refKind ?? ''}:${dep.name}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(dep);
      }
    }
  };
  const walk = (node: unknown, depth: number): void => {
    if (depth > MAX_YAML_DEPTH) {
      ok = false;
      return;
    }
    if (typeof node === 'string') {
      const parsed = parseFormula(node, limits);
      if (!parsed.ok) {
        ok = false;
        return;
      }
      addAll(extractFormulaDependencies(parsed.ast));
      return;
    }
    if (typeof node !== 'object' || node === null || Array.isArray(node)) {
      ok = false;
      return;
    }
    const rec = node as Record<string, unknown>;
    if ('and' in rec && Array.isArray(rec.and)) {
      for (const c of rec.and) walk(c, depth + 1);
    } else if ('or' in rec && Array.isArray(rec.or)) {
      for (const c of rec.or) walk(c, depth + 1);
    } else if ('not' in rec && Array.isArray(rec.not)) {
      for (const c of rec.not) walk(c, depth + 1);
    } else {
      ok = false;
    }
  };
  walk(filter, 0);
  return { deps: out, ok };
}

/** Extracts filter dependencies from `filter`, `limits` for dependency or static analysis in the records formula and workbook engine. */
export function extractFilterDependencies(
  filter: BasesFilterNode | undefined,
  limits?: FormulaLimits
): readonly FormulaDependency[] {
  return validateFilterDependencies(filter, limits).deps;
}

export function readRecordValue(
  record: WorkspaceRecord,
  formulas: Readonly<Record<string, FormulaScalar>>,
  key: string
): FormulaScalar {
  if (key.startsWith('formula.')) {
    const fName = key.slice('formula.'.length);
    return Object.hasOwn(formulas, fName) ? (formulas[fName] ?? null) : null;
  }
  if (key.startsWith('file.')) {
    return readFileMetaProperty(record.file, key.slice('file.'.length));
  }
  const propKey = key.startsWith('note.') ? key.slice('note.'.length) : key;
  if (isBlockedPropertyKey(propKey)) return null;
  if (!Object.hasOwn(record.properties, propKey)) return null;
  return normalizeCanonicalScalar(record.properties[propKey]);
}

export function isPlainObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
