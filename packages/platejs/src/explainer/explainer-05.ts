import {
  FORBIDDEN_KEYS,
  hasControlChar,
  LONE_SURROGATE_RE,
  MAX_EXPLAINER_LATEX_LENGTH,
} from './explainer-01';
import {
  FORBIDDEN_LATEX_COMMAND_RE,
  SAFE_LATEX_PARAM_KEY_RE,
  SAFE_LATEX_PARAM_VALUE_RE,
  type ValidateExplainerLatexResult,
} from './explainer-04';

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
