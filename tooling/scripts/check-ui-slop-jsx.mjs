import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const PLATE_AI_ICON_BG_FIX_HINT =
  'PlateAiIcon renders bare with no background box, tile, or avatar fill; remove the bg-* class or wrapper.';

export const EDITOR_CONTENT_WHITESPACE_FIX_HINT =
  "Add 'whitespace-break-spaces break-words' to className (or remove disableDefaultStyles so Plite preserves whitespace).";

export const EDITOR_STATIC_WHITESPACE_FIX_HINT =
  "Add 'whitespace-break-spaces break-words' to className or import EditorStatic from '@/registry/components/editor/editor-static'.";

const PRESERVED_WHITESPACE_CLASS_RE =
  /\bwhitespace-(?:break-spaces|pre-wrap|pre)\b/;
const PRESERVED_WHITESPACE_STYLE_RE =
  /\bwhiteSpace\s*:\s*['"`](?:break-spaces|pre-wrap|pre)['"`]/;
const PRESERVED_WHITESPACE_CSS_RE =
  /white-space\s*:\s*(?:break-spaces|pre-wrap|pre)\b/;
const PLATE_STATIC_IMPORT_RE =
  /import\s+(?!type\b)\{([^}]+)\}\s+from\s+['"`]platejs\/static['"`]/g;

const PLATE_AI_ICON_BG_WRAPPERS = ['AvatarFallback', 'div', 'span'];
const INTERACTIVE_BG_VARIANT_RE =
  /\b(?:hover|focus|focus-visible|focus-within|active|checked|selected|open|pressed)\b/;

export function splitVariant(token) {
  let depth = 0;
  let lastColon = -1;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ':' && depth === 0) lastColon = i;
  }
  if (lastColon === -1) return { base: token, variant: '' };
  return {
    base: token.slice(lastColon + 1),
    variant: token.slice(0, lastColon),
  };
}

export function lineNumberAt(content, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function stripJsCommentsPreserveLines(content) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < content.length) {
    const ch = content[i];
    const next = content[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < content.length && content[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < content.length) {
        if (content[i] === '*' && content[i + 1] === '/') {
          out += '  ';
          i += 2;
          break;
        }
        out += content[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function findJsxOpeningTags(content, tagName) {
  const code = stripJsCommentsPreserveLines(content);
  const tags = [];
  const openRe = new RegExp(`<${tagName}(?=[\\s/>])`, 'g');
  for (const m of code.matchAll(openRe)) {
    const start = m.index ?? 0;
    let i = start + tagName.length + 1;
    let braceDepth = 0;
    let quote = null;
    while (i < code.length) {
      const ch = code[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === '{') {
        braceDepth += 1;
        i += 1;
        continue;
      }
      if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        i += 1;
        continue;
      }
      if (ch === '>' && braceDepth === 0) {
        tags.push({ index: start, tag: code.slice(start, i + 1) });
        break;
      }
      i += 1;
    }
  }
  return tags;
}

export function extractBalancedProp(tag, propName) {
  const propRe = new RegExp(`\\b${propName}\\s*=\\s*`);
  const match = propRe.exec(tag);
  if (!match) return null;
  const start = match.index + match[0].length;
  const first = tag[start];
  if (first === '"' || first === "'") {
    let i = start + 1;
    while (i < tag.length) {
      if (tag[i] === '\\') {
        i += 2;
        continue;
      }
      if (tag[i] === first) return tag.slice(start, i + 1);
      i += 1;
    }
    return null;
  }
  if (first === '{') {
    let depth = 0;
    let quote = null;
    for (let i = start; i < tag.length; i += 1) {
      const ch = tag[i];
      if (quote) {
        if (ch === '\\') {
          i += 1;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return tag.slice(start, i + 1);
      }
    }
  }
  return null;
}

export function hasDisableDefaultStylesEnabled(tag) {
  const value = extractBalancedProp(tag, 'disableDefaultStyles');
  if (value !== null) {
    return !/^\{\s*false\s*\}$/.test(value);
  }
  return /\bdisableDefaultStyles(?=\s|\/?>)/.test(tag);
}

function localDeclarationHasPreservedWhitespace(content, ident) {
  const declRe = new RegExp(
    `\\b(?:const|let|var|function)\\s+${ident}\\b[^\\n]*`,
    'g'
  );
  for (const m of content.matchAll(declRe)) {
    const start = m.index ?? 0;
    const snippet = content.slice(start, start + 1600);
    if (
      PRESERVED_WHITESPACE_CLASS_RE.test(snippet) ||
      PRESERVED_WHITESPACE_STYLE_RE.test(snippet)
    ) {
      return true;
    }
  }
  return false;
}

function cssDefinesPreservedWhitespace(filePath, classLiteral) {
  if (!filePath) return false;
  const tokens = classLiteral
    .replace(/^['"`]|['"`]$/g, '')
    .split(/\s+/)
    .filter((tok) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(tok));
  if (tokens.length === 0) return false;

  const dirs = [path.dirname(filePath), path.dirname(path.dirname(filePath))];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.css')) continue;
      const css = readFileSync(path.join(dir, entry.name), 'utf-8');
      for (const tok of tokens) {
        const ruleRe = new RegExp(`\\.${tok}\\s*\\{([^}]*)\\}`, 'g');
        for (const m of css.matchAll(ruleRe)) {
          if (PRESERVED_WHITESPACE_CSS_RE.test(m[1] ?? '')) return true;
        }
      }
    }
  }
  return false;
}

export function tagHasPreservedWhitespace(content, tag, filePath) {
  const classNameProp = extractBalancedProp(tag, 'className');
  const styleProp = extractBalancedProp(tag, 'style');

  if (classNameProp && PRESERVED_WHITESPACE_CLASS_RE.test(classNameProp)) {
    return true;
  }
  if (styleProp && PRESERVED_WHITESPACE_STYLE_RE.test(styleProp)) {
    return true;
  }

  for (const prop of [classNameProp, styleProp]) {
    if (!prop) continue;
    for (const m of prop.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g)) {
      const ident = m[1];
      if (
        !ident ||
        ident === 'cn' ||
        ident === 'clsx' ||
        ident === 'undefined'
      ) {
        continue;
      }
      if (localDeclarationHasPreservedWhitespace(content, ident)) {
        return true;
      }
    }
  }

  if (
    classNameProp &&
    (classNameProp.startsWith('"') || classNameProp.startsWith("'")) &&
    cssDefinesPreservedWhitespace(filePath, classNameProp)
  ) {
    return true;
  }

  return false;
}

export function getDirectPlateStaticTagNames(content) {
  const names = [];
  for (const m of content.matchAll(PLATE_STATIC_IMPORT_RE)) {
    const specifiers = (m[1] ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    for (const spec of specifiers) {
      if (/^type\s+/.test(spec)) continue;
      const [imported, alias] = spec.split(/\s+as\s+/).map((s) => s.trim());
      if (imported === 'EditorStatic') {
        names.push(alias || 'EditorStatic');
      }
    }
  }
  return names;
}

function tagHasStaticBgClass(tag) {
  const classMatch = tag.match(
    /\bclassName\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([\s\S]*?)\})/
  );
  if (!classMatch) return false;
  const raw = classMatch[1] ?? classMatch[2] ?? classMatch[3] ?? '';
  const literals =
    classMatch[3] !== undefined
      ? [...raw.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map(
          (m) => m[1] ?? m[2] ?? ''
        )
      : [raw];
  for (const lit of literals) {
    for (const token of lit.trim().split(/\s+/)) {
      if (!token) continue;
      const { base, variant } = splitVariant(token);
      if (variant && INTERACTIVE_BG_VARIANT_RE.test(variant)) continue;
      if (
        base.startsWith('bg-') &&
        base !== 'bg-transparent' &&
        base !== 'bg-none'
      ) {
        return base;
      }
    }
  }
  return false;
}

export function findPlateAiIconBackgroundWrappers(relativePath, content) {
  if (!content.includes('PlateAiIcon')) return [];
  const code = stripJsCommentsPreserveLines(content);
  const findings = [];
  const seenLines = new Set();

  for (const { index, tag } of findJsxOpeningTags(content, 'PlateAiIcon')) {
    const bg = tagHasStaticBgClass(tag);
    if (bg) {
      const line = lineNumberAt(content, index);
      if (!seenLines.has(line)) {
        seenLines.add(line);
        findings.push(
          `${relativePath}:${line}: <PlateAiIcon> has background class "${bg}". ${PLATE_AI_ICON_BG_FIX_HINT}`
        );
      }
    }
  }

  for (const wrapperName of PLATE_AI_ICON_BG_WRAPPERS) {
    const closeTag = `</${wrapperName}>`;
    for (const { index, tag } of findJsxOpeningTags(content, wrapperName)) {
      if (tag.endsWith('/>')) continue;
      const bg = tagHasStaticBgClass(tag);
      if (!bg) continue;
      const afterOpen = index + tag.length;
      const closeIndex = code.indexOf(closeTag, afterOpen);
      if (closeIndex === -1) continue;
      const inner = code.slice(afterOpen, closeIndex).trim();
      if (
        inner.startsWith('<PlateAiIcon') &&
        inner.endsWith('/>') &&
        !inner.includes('<', 1)
      ) {
        const line = lineNumberAt(content, index);
        if (!seenLines.has(line)) {
          seenLines.add(line);
          findings.push(
            `${relativePath}:${line}: <${wrapperName}> wraps <PlateAiIcon> with background class "${bg}". ${PLATE_AI_ICON_BG_FIX_HINT}`
          );
        }
      }
    }
  }

  return findings;
}
