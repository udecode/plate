import { privatePackageNamePattern } from '../../scripts/finalize-plate-declarations.mjs';
import { DISABLE_DIRECTIVE } from './shared.mjs';

const EXCEPTION_HORIZON_DAYS = 90;

// ISO dates order correctly as text.
const isoDay = (date) => date.toISOString().slice(0, 10);

const EXCEPTION_SUFFIX =
  /--\s*\S.*;\s*expires\s+(\d{4}-\d{2}-\d{2})\s*;\s*approved\s+\S+/u;

// TypeScript's scanner tests a line comment whole and a block comment from the
// start of its last line. It reads `@ts-nocheck` only as a `//` pragma before
// the file's first token, in any case.
const SUPPRESSION_LINE = /^\/\/\/?\s*@(ts-expect-error|ts-ignore)/u;

const SUPPRESSION_BLOCK = /^(?:\/|\*)*\s*@(ts-expect-error|ts-ignore)/u;

const NOCHECK_PRAGMA = /^\/\/\/?\s*@(ts-nocheck)(?:[^\S\r\n]|:|$)/iu;

const TS_SUPPRESSION_FAST_RE = /@ts-/iu;

const LAST_LINE = /[^\n\r\u2028\u2029]*$/u;

const directiveAt = (pattern, text, start) => {
  const trimmed = text.trimStart();
  const match = pattern.exec(trimmed);
  if (!match) return null;
  const at = start + text.length - trimmed.length + trimmed.indexOf('@');
  return { directive: match[1], range: [at, at + 1 + match[1].length] };
};

const suppressionIn = (comment, leading) => {
  const [start] = comment.range;
  if (comment.type === 'Line') {
    const text = `//${comment.value}`;
    return (
      directiveAt(SUPPRESSION_LINE, text, start) ??
      (leading ? directiveAt(NOCHECK_PRAGMA, text, start) : null)
    );
  }
  if (comment.type !== 'Block') return null;
  const text = `/*${comment.value}*/`;
  const lastLine = text.search(LAST_LINE);
  return directiveAt(SUPPRESSION_BLOCK, text.slice(lastLine), start + lastLine);
};

export const noTsSuppression = {
  create(context) {
    return {
      Program(node) {
        if (!TS_SUPPRESSION_FAST_RE.test(context.sourceCode.text)) return;
        const firstToken = node.body[0]?.range[0] ?? Number.POSITIVE_INFINITY;
        for (const comment of context.sourceCode.getAllComments()) {
          const found = suppressionIn(comment, comment.range[1] <= firstToken);
          if (!found) continue;
          context.report({
            data: { directive: found.directive },
            messageId: 'suppressed',
            node: { range: found.range },
          });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Source declares the types it is missing instead of suppressing the type error.',
    },
    messages: {
      suppressed:
        "`@{{directive}}` hides a type error instead of fixing it (baselined in this file: {{baselined}}). Declare the missing types, such as a `declare module` in a local `.d.ts` or the dependency's own types, or repair the owning API type.",
    },
    type: 'problem',
  },
};

export const noPliteJsdoc = {
  create(context) {
    return {
      Program() {
        const { text } = context.sourceCode;
        if (!text.includes('/**') || !privatePackageNamePattern.test(text)) {
          return;
        }
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type !== 'Block' || !comment.value.startsWith('*')) {
            continue;
          }
          const match = privatePackageNamePattern.exec(comment.value);
          if (!match) continue;
          const mentionStart = comment.range[0] + '/*'.length + match.index;
          context.report({
            messageId: 'named',
            node: { range: [mentionStart, mentionStart + match[0].length] },
          });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'JSDoc in platejs source never names Plite, because the build copies it into the published declarations.',
    },
    messages: {
      named:
        'This JSDoc names Plite (baselined in this file: {{baselined}}). The platejs build copies JSDoc into its published declarations, where `tooling/scripts/finalize-plate-declarations.mjs` refuses any Plite mention at `pnpm build`. Describe the behavior without naming the private layer.',
    },
    type: 'problem',
  },
};

const todayIso = () => isoDay(new Date());
const horizonIso = () => {
  const horizon = new Date();
  horizon.setUTCDate(horizon.getUTCDate() + EXCEPTION_HORIZON_DAYS);
  return isoDay(horizon);
};

export const exceptionFormat = {
  create(context) {
    return {
      Program() {
        const { text } = context.sourceCode;
        if (
          !text.includes('plate/') ||
          (!text.includes('oxlint-disable') && !text.includes('eslint-disable'))
        ) {
          return;
        }
        const nowDay = todayIso();
        const maxDay = horizonIso();
        for (const comment of context.sourceCode.getAllComments()) {
          const directive = DISABLE_DIRECTIVE.exec(comment.value);
          if (!directive || !/\bplate\//u.test(directive[2])) continue;

          const date = EXCEPTION_SUFFIX.exec(directive[2])?.[1];
          const expires = date && new Date(`${date}T00:00:00Z`);

          if (
            !expires ||
            Number.isNaN(expires.getTime()) ||
            isoDay(expires) !== date
          ) {
            context.report({ messageId: 'format', node: comment });
          } else if (date < nowDay) {
            context.report({
              data: { date },
              messageId: 'expired',
              node: comment,
            });
          } else if (date > maxDay) {
            context.report({
              data: { date, days: String(EXCEPTION_HORIZON_DAYS) },
              messageId: 'tooLong',
              node: comment,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'An exception to a plate/* rule names its reason, expiry date and approver.',
    },
    messages: {
      expired:
        'This plate/* exception expired on {{date}}. Fix the code, or renew it with a human approver.',
      format:
        'A plate/* exception ends with `-- <reason>; expires <YYYY-MM-DD>; approved <name>`, with a real date.',
      tooLong:
        'This plate/* exception runs to {{date}}; an exception lasts at most {{days}} days.',
    },
    type: 'problem',
  },
};

const COMMENT_DIRECTIVE_RE =
  /^\s*(?:oxlint-|eslint-|@ts-|biome-|prettier-|istanbul\b|v8\b|c8\b|webpack|vite|rollup|@vitest|@jest|TODO\b|FIXME\b|NOTE\b|HACK\b|XXX\b|Copyright\b|SPDX-)/iu;

const DIVIDER_COMMENT_RE =
  /^(?:[-=*─━═~#/+]{4,}\s*[^a-zA-Z0-9]*|[-=*─━═]{3,}\s+.+?\s+[-=*─━═]{3,})$/u;

const AAA_NARRATOR_RE =
  /^(?:arrange|act|assert|given|when|then|step\s+\d+)\s*[:.]?$/iu;

const FILLER_NARRATOR_RE =
  /^(?:helper\s+(?:function|method)\s+to\b|return\s+the\s+result\b|initialize\s+variables?\b|import\s+dependencies\b|define\s+constants?\b)/iu;

export const noLowValueComments = {
  create(context) {
    return {
      Program() {
        const { text } = context.sourceCode;
        if (!text.includes('//') && !text.includes('/*')) return;
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type === 'Block' && comment.value.startsWith('*')) {
            continue;
          }
          const trimmed = comment.value.trim();
          if (
            !trimmed ||
            COMMENT_DIRECTIVE_RE.test(trimmed) ||
            trimmed.includes('http://') ||
            trimmed.includes('https://')
          ) {
            continue;
          }
          if (
            DIVIDER_COMMENT_RE.test(trimmed) ||
            AAA_NARRATOR_RE.test(trimmed) ||
            FILLER_NARRATOR_RE.test(trimmed)
          ) {
            context.report({
              messageId: 'lowValue',
              node: comment,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow visual divider banners and narrator comments that restate the code.',
    },
    messages: {
      lowValue:
        'Remove divider or narrator comment (baselined in this file: {{baselined}}). Keep comments only for non-obvious reasons, invariants, or external quirks.',
    },
    type: 'problem',
  },
};

const TS_SUPPRESSION_RE = /^\s*@(ts-expect-error|ts-ignore)\b(.*)$/su;

export const requireSuppressionReason = {
  create(context) {
    return {
      Program() {
        const { text } = context.sourceCode;
        if (
          !text.includes('oxlint-disable') &&
          !text.includes('eslint-disable') &&
          !text.includes('@ts-')
        ) {
          return;
        }
        for (const comment of context.sourceCode.getAllComments()) {
          const disable = DISABLE_DIRECTIVE.exec(comment.value);
          if (disable) {
            const rest = disable[2].trim();
            if (/\bplate\//u.test(rest)) continue;
            const reasonIdx = rest.indexOf('--');
            const reason =
              reasonIdx === -1 ? '' : rest.slice(reasonIdx + 2).trim();
            if (reason.length < 3) {
              context.report({
                messageId: 'missingDisableReason',
                node: comment,
              });
            }
            continue;
          }

          const tsMatch = TS_SUPPRESSION_RE.exec(comment.value);
          if (tsMatch) {
            const reason = tsMatch[2].replace(/^[\s:—–-]+/u, '').trim();
            if (reason.length < 3) {
              context.report({
                data: { directive: `@${tsMatch[1]}` },
                messageId: 'missingTsReason',
                node: comment,
              });
            }
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require every lint disable and TypeScript suppression comment to state why.',
    },
    messages: {
      missingDisableReason:
        'Lint suppression needs a reason after `--` (baselined in this file: {{baselined}}), e.g. `// oxlint-disable-next-line <rule> -- <why>`.',
      missingTsReason:
        '`{{directive}}` needs a short reason explaining why the error is expected (baselined in this file: {{baselined}}).',
    },
    type: 'problem',
  },
};
