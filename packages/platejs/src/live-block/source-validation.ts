import { hasControlChar, LONE_SURROGATE_RE } from '../safety/untrusted';

/** Upper safety cap on explainer diagram bytes (64 * 1024) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_DIAGRAM_BYTES = 64 * 1024;

/** Upper safety cap on explainer diagram lines (500) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_DIAGRAM_LINES = 500;

/** Upper safety cap on explainer bindings (32) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_BINDINGS = 32;

/** Upper safety cap on explainer sensitivity axis (10) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_SENSITIVITY_AXIS = 10;

/** Upper safety cap on explainer sensitivity cells (100) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_SENSITIVITY_CELLS = 100;

/** Upper safety cap on explainer latex length (2048) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_LATEX_LENGTH = 2048;

export const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const DIAGRAM_CODE_LANGUAGES = new Set([
  'd2',
  'dot',
  'graphviz',
  'mermaid',
  'plantuml',
  'svg',
]);

/** Canonical is diagram code block language constant defined for the live explainer diagram, SVG, and binding engine. */
export const isDiagramCodeBlockLanguage = (language: unknown): boolean =>
  typeof language === 'string' &&
  DIAGRAM_CODE_LANGUAGES.has(language.trim().toLowerCase());

// Multi-grammar Mermaid safety validator

/** Discriminated union of 2 validate diagram source result shapes in the live explainer diagram, SVG, and binding engine. */
export type ValidateDiagramSourceResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; reason: string }>;

/** Decides if an SVG source is safe. The sanitizer is large, so a caller that shows SVG passes it in. */
export type CheckSvg = (source: string) => ValidateDiagramSourceResult;

const refuseSvg: CheckSvg = () => ({
  ok: false,
  reason: 'SVG diagram sources need an SVG sanitizer.',
});

const MERMAID_DIRECTIVE_RE = /%%\{[\s\S]*?\}%%/;

const MERMAID_CLICK_STMT_RE = /^click\s+[A-Za-z0-9_.:-]+\b/i;

const MERMAID_DANGEROUS_HTML_RE =
  /<\s*(?:script|iframe|foreignobject|object|embed|svg|img|link|meta|style|form|input|button)\b/i;

const MERMAID_EVENT_ATTR_RE = /\bon[a-z]{2,20}\s*=/i;

const MERMAID_UNSAFE_URI_RE =
  /(?:javascript|vbscript)\s*:|data\s*:\s*(?:text\/html|image\/svg\+xml)/i;

const MERMAID_UNSAFE_STYLE_RE =
  /^(?:style|classDef|linkStyle)\b.*(?:url\s*\(|@import|expression\s*\(|\\)/i;

export const splitMermaidStatements = (line: string): string[] => {
  const out: string[] = [];
  let current = '';
  let inDouble = false;
  let bracketDepth = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inDouble) {
      if (ch === '[' || ch === '(' || ch === '{') bracketDepth += 1;
      else if (ch === ']' || ch === ')' || ch === '}') {
        bracketDepth = Math.max(0, bracketDepth - 1);
      } else if (ch === ';' && bracketDepth === 0) {
        out.push(current);
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.length > 0) out.push(current);
  return out;
};

/**
 * Validate diagram source (Mermaid of any grammar, or raw SVG) against script
 * sinks, Mermaid directives (`%%{init:...}%%`), statement-level `click`
 * directives, unsafe URIs, and embedded HTML tags without breaking legitimate
 * node labels such as `A[Click here]` or non-flowchart grammars (`sequenceDiagram`).
 */
export const validateExplainerDiagramSource = (
  source: unknown,
  kind: 'auto' | 'mermaid' | 'svg' = 'auto',
  checkSvg: CheckSvg = refuseSvg
): ValidateDiagramSourceResult => {
  if (typeof source !== 'string') {
    return { ok: false, reason: 'Diagram source must be a string.' };
  }
  const trimmed = source.trim();
  if (trimmed.length === 0) {
    return { ok: true };
  }
  if (hasControlChar(source, true) || LONE_SURROGATE_RE.test(source)) {
    return {
      ok: false,
      reason: 'Diagram source contains disallowed control characters.',
    };
  }
  if (
    new TextEncoder().encode(source).byteLength > MAX_EXPLAINER_DIAGRAM_BYTES
  ) {
    return {
      ok: false,
      reason: `Diagram source exceeds ${MAX_EXPLAINER_DIAGRAM_BYTES} bytes.`,
    };
  }

  const looksLikeSvg =
    kind === 'svg' ||
    (kind === 'auto' &&
      (trimmed.startsWith('<svg') ||
        trimmed.startsWith('<?xml') ||
        trimmed.startsWith('<!DOCTYPE')));

  if (looksLikeSvg) {
    return checkSvg(source);
  }

  const lines = source.split(/\r?\n/);
  if (lines.length > MAX_EXPLAINER_DIAGRAM_LINES) {
    return {
      ok: false,
      reason: `Diagram source exceeds ${MAX_EXPLAINER_DIAGRAM_LINES} lines.`,
    };
  }
  if (MERMAID_DIRECTIVE_RE.test(source)) {
    return {
      ok: false,
      reason: 'Mermaid %%{...}%% init directives are disallowed.',
    };
  }
  if (MERMAID_DANGEROUS_HTML_RE.test(source)) {
    return {
      ok: false,
      reason: 'Embedded HTML/script tags are disallowed in diagram source.',
    };
  }
  if (MERMAID_EVENT_ATTR_RE.test(source)) {
    return {
      ok: false,
      reason:
        'Inline event handler attributes are disallowed in diagram source.',
    };
  }
  if (MERMAID_UNSAFE_URI_RE.test(source)) {
    return {
      ok: false,
      reason: 'Unsafe URI scheme is disallowed in diagram source.',
    };
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%')) continue;
    const statements = splitMermaidStatements(line);
    for (const stmt of statements) {
      const s = stmt.trim();
      if (!s) continue;
      if (MERMAID_CLICK_STMT_RE.test(s)) {
        return {
          ok: false,
          reason: 'Mermaid click directives are disallowed.',
        };
      }
      if (MERMAID_UNSAFE_STYLE_RE.test(s)) {
        return {
          ok: false,
          reason: 'Unsafe CSS expression or url() in Mermaid style directive.',
        };
      }
    }
  }

  return { ok: true };
};

// Safe bounded KaTeX parameter interpolation

const FORBIDDEN_LATEX_COMMAND_RE =
  /\\(?:href|url|htmlData|htmlClass|htmlId|htmlStyle|includegraphics|def|gdef|edef|xdef|let|futurelet|newcommand|renewcommand|input|include|write|openout|catcode)\b/i;

const SAFE_LATEX_PARAM_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;

const SAFE_LATEX_PARAM_VALUE_RE = /^[A-Za-z0-9.,+\-*/()%$\s:/]{0,64}$/;

/** Discriminated union of 2 validate explainer latex result shapes in the live explainer diagram, SVG, and binding engine. */
export type ValidateExplainerLatexResult =
  | Readonly<{ latex: string; ok: true }>
  | Readonly<{ ok: false; reason: string }>;

/**
 * Validate a LaTeX template and safely interpolate `{{param}}` placeholders
 * with plain numeric/text values (blocking raw LaTeX command injection, macro
 * definitions, and unsafe KaTeX extensions). Always render with `trust: false,
 * maxExpand: 100, maxSize: 10`.
 */
export const interpolateExplainerLatex = (
  rawTemplate: unknown,
  params?: Readonly<Record<string, unknown>>
): ValidateExplainerLatexResult => {
  if (typeof rawTemplate !== 'string') {
    return { ok: false, reason: 'Formula latex must be a string.' };
  }
  if (rawTemplate.length > MAX_EXPLAINER_LATEX_LENGTH) {
    return {
      ok: false,
      reason: `Formula latex exceeds ${MAX_EXPLAINER_LATEX_LENGTH} characters.`,
    };
  }
  if (
    hasControlChar(rawTemplate, true) ||
    LONE_SURROGATE_RE.test(rawTemplate)
  ) {
    return {
      ok: false,
      reason: 'Formula latex contains disallowed control characters.',
    };
  }
  if (FORBIDDEN_LATEX_COMMAND_RE.test(rawTemplate)) {
    return {
      ok: false,
      reason: 'Formula latex contains a disallowed KaTeX command.',
    };
  }

  let rejectedReason: string | null = null;
  const interpolated = rawTemplate.replace(
    /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g,
    (_match, rawKey: string) => {
      if (!SAFE_LATEX_PARAM_KEY_RE.test(rawKey) || FORBIDDEN_KEYS.has(rawKey)) {
        rejectedReason = `Invalid formula parameter "${rawKey}".`;
        return '';
      }
      const rawVal =
        params && Object.hasOwn(params, rawKey) ? params[rawKey] : undefined;
      if (rawVal === undefined || rawVal === null) return '0';
      let formatted: string;
      if (typeof rawVal === 'number') {
        formatted = Number.isFinite(rawVal)
          ? String(Object.is(rawVal, -0) ? 0 : rawVal)
          : '0';
      } else if (typeof rawVal === 'string') {
        formatted = rawVal.trim();
      } else if (typeof rawVal === 'boolean') {
        formatted = rawVal ? '1' : '0';
      } else {
        rejectedReason = `Formula parameter "${rawKey}" must be a scalar value.`;
        return '';
      }
      if (!SAFE_LATEX_PARAM_VALUE_RE.test(formatted)) {
        rejectedReason = `Formula parameter "${rawKey}" contains disallowed LaTeX characters.`;
        return '';
      }
      return formatted
        .replaceAll('%', '\\%')
        .replaceAll('$', '\\$')
        .replaceAll(/(?<=\d),(?=\d)/gu, '{,}');
    }
  );

  if (rejectedReason) {
    return { ok: false, reason: rejectedReason };
  }
  if (interpolated.length > MAX_EXPLAINER_LATEX_LENGTH) {
    return {
      ok: false,
      reason: `Interpolated formula exceeds ${MAX_EXPLAINER_LATEX_LENGTH} characters.`,
    };
  }
  if (FORBIDDEN_LATEX_COMMAND_RE.test(interpolated)) {
    return {
      ok: false,
      reason: 'Interpolated formula contains a disallowed command.',
    };
  }

  return { latex: interpolated, ok: true };
};
