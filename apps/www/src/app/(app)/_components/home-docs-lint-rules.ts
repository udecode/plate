import type { LintRule } from 'platejs/labs/diagnostics';

import {
  commaSpacing,
  fillerWords,
  isProse,
} from '@/registry/components/editor/lint';

export const HOME_DOCS_LINT_RULES: readonly LintRule[] = [
  {
    check: (text, { block, editor }) =>
      isProse(editor, block)
        ? Array.from(text.matchAll(/\baudit ledger\b/gi), (match) => ({
            end: match.index + match[0].length,
            fixes: [{ text: 'immutable ledger' }],
            message:
              'SOC 2 CC7.2 requires an immutable ledger for approval logs.',
            start: match.index,
          }))
        : [],
    id: 'compliance/immutable-ledger',
    severity: 'error',
  },
  {
    check: (text, { block, editor }) => {
      if (!isProse(editor, block)) return [];

      const findings = [];

      for (const match of text.matchAll(/\b(encrypted\s+)?backup stores\b/gi)) {
        if (match[1]) continue;

        findings.push({
          end: match.index + match[0].length,
          fixes: [{ text: 'encrypted backup stores' }],
          message: 'DPA §4.2 requires specifying encrypted backup stores.',
          start: match.index,
        });
      }

      return findings;
    },
    id: 'compliance/backup-encryption',
    severity: 'warning',
  },
  {
    check: (text, { block, editor }) =>
      isProse(editor, block)
        ? Array.from(
            text.matchAll(/\bSection\s+(\d+(?:\.\d+)*)\b/g),
            (match) => ({
              end: match.index + match[0].length,
              fixes: [{ text: `§${match[1]}` }],
              message: `Use § for clause references (§${match[1]}).`,
              start: match.index,
            })
          )
        : [],
    id: 'style/section-symbol',
    severity: 'info',
  },
  fillerWords,
  commaSpacing,
];
