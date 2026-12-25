import type * as TS from '@typescript/typescript6';

const FENCE_OPEN_REGEX = /^\s*(`{3,}|~{3,})([^\n]*)$/;
const CODE_LANG_REGEX = /^(?:tsx?|jsx?|typescript|javascript)(?:\s|$)/;
export const REMOVED_REGISTRY_KIT_PREFIX = '@/components/editor/plugins/';

let tsModule: typeof TS | undefined;
async function getTs() {
  if (!tsModule) {
    const mod = await import('@typescript/typescript6');
    tsModule = mod.default;
  }
  return tsModule;
}

export type FenceImportSpec = {
  defaultName: string | null;
  kind: 'export' | 'import';
  namedBindings: string[];
  specifier: string;
};

const FENCE_IMPORT_RE =
  /(?:^|[;\n])\s*import\s+(?:type\s+)?([\s\S]*?)\s+from\s*(['"])([^'"]+)\2/gu;
const FENCE_SIDE_EFFECT_IMPORT_RE = /(?:^|[;\n])\s*import\s*(['"])([^'"]+)\1/gu;
const FENCE_EXPORT_FROM_RE =
  /(?:^|[;\n])\s*export\s+(?:type\s+)?(\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[\s\S]*?\})\s*from\s*(['"])([^'"]+)\2/gu;
const IDENT_RE = /^[A-Za-z_$][\w$]*$/u;
const BINDING_RE =
  /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+[A-Za-z_$][\w$]*)?$/u;

function stripCommentsAndTemplates(code: string): string | null {
  let out = '';
  let i = 0;
  const len = code.length;

  const scanTemplate = (start: number): number => {
    let idx = start + 1;
    while (idx < len) {
      const ch = code[idx];
      if (ch === '\\') {
        idx += 2;
        continue;
      }
      if (ch === '`') {
        return idx + 1;
      }
      if (ch === '$' && code[idx + 1] === '{') {
        idx += 2;
        let depth = 1;
        while (idx < len && depth > 0) {
          const c = code[idx];
          if (c === '/' && code[idx + 1] === '/') {
            const nl = code.indexOf('\n', idx + 2);
            idx = nl === -1 ? len : nl + 1;
          } else if (c === '/' && code[idx + 1] === '*') {
            const end = code.indexOf('*/', idx + 2);
            if (end === -1) return -1;
            idx = end + 2;
          } else if (c === "'" || c === '"') {
            idx += 1;
            while (idx < len && code[idx] !== c) {
              idx += code[idx] === '\\' ? 2 : 1;
            }
            if (idx >= len) return -1;
            idx += 1;
          } else if (c === '`') {
            idx = scanTemplate(idx);
            if (idx === -1) return -1;
          } else if (c === '{') {
            depth += 1;
            idx += 1;
          } else if (c === '}') {
            depth -= 1;
            idx += 1;
          } else {
            idx += 1;
          }
        }
        if (depth !== 0) return -1;
        continue;
      }
      idx += 1;
    }
    return -1;
  };

  while (i < len) {
    const ch = code[i];
    if (ch === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i + 2);
      out += ' ';
      i = nl === -1 ? len : nl;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      if (end === -1) return null;
      out += ' ';
      i = end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const start = i;
      i += 1;
      while (i < len && code[i] !== ch) {
        if (code[i] === '\\') {
          if (code[i + 1] === '\n' || code[i + 1] === '\r') return null;
          i += 2;
        } else if (code[i] === '\n') {
          return null;
        } else {
          i += 1;
        }
      }
      if (i >= len) return null;
      i += 1;
      out += code.slice(start, i);
      continue;
    }
    if (ch === '`') {
      const next = scanTemplate(i);
      if (next === -1) return null;
      out += "''";
      i = next;
      continue;
    }
    out += ch;
    i += 1;
  }

  return out;
}

export function extractFenceImportsFast(
  code: string
): FenceImportSpec[] | null {
  if (
    !code.includes('platejs') &&
    !code.includes(REMOVED_REGISTRY_KIT_PREFIX) &&
    !code.includes('@udecode/plate')
  ) {
    return [];
  }

  const stripped = stripCommentsAndTemplates(code);
  if (stripped === null) return null;

  const results: FenceImportSpec[] = [];

  for (const match of stripped.matchAll(FENCE_IMPORT_RE)) {
    const clause = match[1].trim();
    const specifier = match[3];
    if (clause.includes('\nimport ') || clause.includes(';')) return null;
    let defaultName: string | null = null;
    const namedBindings: string[] = [];

    if (clause.startsWith('*')) {
      if (!/^\*\s+as\s+[A-Za-z_$][\w$]*$/u.test(clause)) return null;
    } else if (clause.startsWith('{') && clause.endsWith('}')) {
      const inner = clause.slice(1, -1);
      for (const rawPart of inner.split(',')) {
        const part = rawPart.trim();
        if (!part) continue;
        const m = BINDING_RE.exec(part);
        if (!m) return null;
        namedBindings.push(m[1]);
      }
    } else if (clause.includes('{')) {
      const commaIdx = clause.indexOf(',');
      if (commaIdx === -1) return null;
      const defPart = clause.slice(0, commaIdx).trim();
      const restPart = clause.slice(commaIdx + 1).trim();
      if (!IDENT_RE.test(defPart)) return null;
      defaultName = defPart;
      if (restPart.startsWith('{') && restPart.endsWith('}')) {
        for (const rawPart of restPart.slice(1, -1).split(',')) {
          const part = rawPart.trim();
          if (!part) continue;
          const m = BINDING_RE.exec(part);
          if (!m) return null;
          namedBindings.push(m[1]);
        }
      } else if (!/^\*\s+as\s+[A-Za-z_$][\w$]*$/u.test(restPart)) {
        return null;
      }
    } else if (IDENT_RE.test(clause)) {
      defaultName = clause;
    } else {
      return null;
    }

    results.push({ defaultName, kind: 'import', namedBindings, specifier });
  }

  for (const match of stripped.matchAll(FENCE_SIDE_EFFECT_IMPORT_RE)) {
    results.push({
      defaultName: null,
      kind: 'import',
      namedBindings: [],
      specifier: match[2],
    });
  }

  for (const match of stripped.matchAll(FENCE_EXPORT_FROM_RE)) {
    const clause = match[1].trim();
    const specifier = match[3];
    const namedBindings: string[] = [];
    if (clause.startsWith('{') && clause.endsWith('}')) {
      for (const rawPart of clause.slice(1, -1).split(',')) {
        const part = rawPart.trim();
        if (!part) continue;
        const m = BINDING_RE.exec(part);
        if (!m) return null;
        namedBindings.push(m[1]);
      }
    }
    results.push({
      defaultName: null,
      kind: 'export',
      namedBindings,
      specifier,
    });
  }

  return results;
}

export async function extractFenceImportsTs(
  code: string
): Promise<FenceImportSpec[]> {
  const ts = await getTs();
  const sf = ts.createSourceFile(
    'snippet.tsx',
    code,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX
  );
  const results: FenceImportSpec[] = [];

  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) {
      continue;
    }
    if (!stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) {
      continue;
    }
    const specifier = stmt.moduleSpecifier.text;
    if (ts.isImportDeclaration(stmt)) {
      const defaultName = stmt.importClause?.name?.text ?? null;
      const namedBindings: string[] = [];
      const bindings = stmt.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          namedBindings.push((element.propertyName ?? element.name).text);
        }
      }
      results.push({ defaultName, kind: 'import', namedBindings, specifier });
    } else {
      const namedBindings: string[] = [];
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const element of stmt.exportClause.elements) {
          namedBindings.push((element.propertyName ?? element.name).text);
        }
      }
      results.push({
        defaultName: null,
        kind: 'export',
        namedBindings,
        specifier,
      });
    }
  }

  return results;
}

export function extractCodeFences(markdown: string) {
  const fences: Array<{ code: string; meta: string }> = [];
  let activeFence: string | null = null;
  let activeMeta = '';
  let lines: string[] = [];

  for (const line of markdown.split('\n')) {
    const match = FENCE_OPEN_REGEX.exec(line);
    const marker = match?.[1];

    if (!activeFence) {
      if (marker) {
        activeFence = marker;
        activeMeta = (match?.[2] ?? '').trim();
        lines = [];
      }
      continue;
    }

    if (
      marker &&
      marker.startsWith(activeFence[0]) &&
      marker.length >= activeFence.length &&
      (match?.[2] ?? '').trim() === ''
    ) {
      if (CODE_LANG_REGEX.test(activeMeta)) {
        fences.push({ code: lines.join('\n'), meta: activeMeta });
      }
      activeFence = null;
      activeMeta = '';
      lines = [];
      continue;
    }

    lines.push(line);
  }

  return fences;
}
