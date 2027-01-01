import ts from '@typescript/typescript6';

import { lineOf, type UiOverlayViolation } from './ast-helpers.mts';
import type { FileRuleFlags } from './file-flags.mts';
import { SUGGESTION_REVIEW_SHARED_NAMES } from './targets.mts';

const SUGGESTION_REVIEW_SHARED_RE =
  /\b(?:watchSuggestionThreads|areRelatedSuggestionsOwnedByEditor|classifySuggestionRefusal|decideSuggestionBatch|decideSuggestionGroup|firstSuggestionGroupRange|formatSuggestionOutcomeMessage)\b/u;

export function createSuggestionChecks(
  normalized: string,
  flags: FileRuleFlags,
  sourceFile: ts.SourceFile,
  sourceText: string,
  violations: UiOverlayViolation[]
) {
  let reviewQueueHasSyncOpening = false;
  let reviewQueueChecksRelatedOwnership = false;
  let reviewBarSelectContentCount = 0;
  let reviewBarAcceptAllTextCount = 0;

  const hasSuggestionSharedName =
    !flags.suggestionReviewOwner &&
    SUGGESTION_REVIEW_SHARED_RE.test(sourceText);
  const active =
    hasSuggestionSharedName ||
    flags.suggestionDecisionCaller ||
    flags.suggestionReviewBar ||
    flags.suggestionReviewQueue;

  const visitNode = (node: ts.Node) => {
    if (!active) return;

    if (!flags.suggestionReviewOwner) {
      if (hasSuggestionSharedName || flags.suggestionDecisionCaller) {
        const declaredName =
          ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
            ? node.name.text
            : ts.isFunctionDeclaration(node)
              ? node.name?.text
              : undefined;

        if (declaredName === 'watchSuggestionThreads') {
          violations.push({
            file: normalized,
            fix: "Import watchSuggestionThreads from '@/registry/lib/suggestion-review' instead of duplicating it inline.",
            invariant: 'no-duplicated-watch-suggestion-threads',
            line: lineOf(sourceFile, node),
          });
        } else if (
          declaredName &&
          SUGGESTION_REVIEW_SHARED_NAMES.has(declaredName)
        ) {
          violations.push({
            file: normalized,
            fix: `Import ${declaredName} from '@/registry/lib/suggestion-review' instead of duplicating it inline.`,
            invariant: 'single-suggestion-decision-owner',
            line: lineOf(sourceFile, node),
          });
        } else if (
          flags.suggestionDecisionCaller &&
          declaredName === 'shouldWithdrawOwn'
        ) {
          violations.push({
            file: normalized,
            fix: "Route group suggestion decisions through decideSuggestionGroup from '@/registry/lib/suggestion-review' instead of duplicating own-change withdraw logic inline.",
            invariant: 'single-suggestion-decision-owner',
            line: lineOf(sourceFile, node),
          });
        }
      }

      if (flags.suggestionDecisionCaller) {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'withdraw'
        ) {
          violations.push({
            file: normalized,
            fix: "Route own-change withdrawals through decideSuggestionGroup from '@/registry/lib/suggestion-review' instead of calling withdraw() inline.",
            invariant: 'single-suggestion-decision-owner',
            line: lineOf(sourceFile, node),
          });
        }

        if (
          ts.isBinaryExpression(node) &&
          (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
            node.operatorToken.kind ===
              ts.SyntaxKind.ExclamationEqualsEqualsToken)
        ) {
          const leftText = node.left.getText(sourceFile);
          const rightText = node.right.getText(sourceFile);
          const isRawReasonCheck =
            (rightText === "'sync-decide-denied'" ||
              rightText === '"sync-decide-denied"') &&
            (leftText.endsWith('.reason') || leftText === 'refusalReason');

          if (isRawReasonCheck) {
            violations.push({
              file: normalized,
              fix: "Classify suggestion decision refusals through classifySuggestionRefusal / decideSuggestionGroup / decideSuggestionBatch from '@/registry/lib/suggestion-review' instead of hand-inspecting refusal.reason.",
              invariant: 'single-suggestion-decision-owner',
              line: lineOf(sourceFile, node),
            });
          }
        }
      }
    }

    if (flags.suggestionReviewQueue && ts.isIdentifier(node)) {
      if (node.text === 'syncOpening') reviewQueueHasSyncOpening = true;
      if (node.text === 'areRelatedSuggestionsOwnedByEditor') {
        reviewQueueChecksRelatedOwnership = true;
      }
    }

    if (flags.suggestionReviewBar) {
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        ts.isIdentifier(node.tagName) &&
        node.tagName.text === 'SelectContent'
      ) {
        reviewBarSelectContentCount += 1;
      }
      if (ts.isJsxText(node) && node.text.trim() === 'Accept all') {
        reviewBarAcceptAllTextCount += 1;
      }
    }
  };

  const finalize = () => {
    if (
      flags.suggestionReviewQueue &&
      (!reviewQueueHasSyncOpening || !reviewQueueChecksRelatedOwnership)
    ) {
      violations.push({
        file: normalized,
        fix: "Guard SuggestionReviewBar actions with syncOpening (when syncStatus.connection === 'opening') and gate foreign Reject related with areRelatedSuggestionsOwnedByEditor from '@/registry/lib/suggestion-review'.",
        invariant: 'suggestion-review-bar-sync-guards',
        line: 1,
      });
    }

    if (
      flags.suggestionReviewBar &&
      (reviewBarSelectContentCount > 1 || reviewBarAcceptAllTextCount > 1)
    ) {
      violations.push({
        file: normalized,
        fix: 'Share single AuthorFilterSelect and BulkDecisionButtons subcomponents across the wide SuggestionReviewBar row and the narrow Review options popover instead of duplicating SelectContent or Accept all JSX.',
        invariant: 'suggestion-review-bar-no-duplicated-controls',
        line: 1,
      });
    }
  };

  return { finalize, visitNode };
}
