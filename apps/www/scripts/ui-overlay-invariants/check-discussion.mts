import path from 'node:path';

import ts from '@typescript/typescript6';

import { lineOf, type UiOverlayViolation } from './ast-helpers.mts';
import type { FileRuleFlags } from './file-flags.mts';

export function createDiscussionChecks(
  normalized: string,
  flags: FileRuleFlags,
  sourceFile: ts.SourceFile,
  sourceText: string,
  violations: UiOverlayViolation[]
) {
  let callsBuildDiscussionMarginStyle = false;
  let foundSharedMarginExcludedVariants = false;
  let commentCardHeaderSource = '';
  let rendersCommentCardHeader = false;
  let resolveBlockBadgeSource = '';
  let discussionBlockClassSource = '';
  let discussionBlockSlotClassSource = '';
  let callsResolveBlockBadge = false;
  let usesDiscussionBlockClass = false;
  let usesDiscussionBlockSlotClass = false;
  let usesMessagesSquareIcon = false;
  let callsUsePendingCommentHandoff = false;
  let hasLegacySubmitHandoffRef = false;

  const fileBasename = path.basename(normalized);
  const active =
    flags.discussion ||
    flags.commentDraft ||
    flags.zeroPlatejsComment ||
    flags.commentComposer ||
    flags.discussionPanel ||
    flags.commentCard ||
    flags.discussionSuggestionCard ||
    flags.discussionShared ||
    flags.discussionEntry ||
    flags.lazyEditorKits ||
    flags.discussionPopover ||
    flags.floatingDiscussion;

  const visitNode = (node: ts.Node) => {
    if (!active) return;

    if (
      flags.discussion &&
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      (node.moduleSpecifier.text === 'platejs/table' ||
        node.moduleSpecifier.text.startsWith('platejs/table/'))
    ) {
      violations.push({
        file: normalized,
        fix: "Remove platejs/table imports from discussion.tsx and consume neutral kind: 'grid' parts from AuthoredPlugin.read.groupDetails.",
        invariant: 'discussion-no-table-import',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      flags.commentDraft &&
      ts.isIdentifier(node) &&
      node.text === 'structuredClone'
    ) {
      violations.push({
        file: normalized,
        fix: 'Remove raw structuredClone from comment draft modules; Plate Value snapshots are immutable and fitCommentBody constructs fresh nodes.',
        invariant: 'comment-no-structured-clone',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      flags.zeroPlatejsComment &&
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      (node.moduleSpecifier.text === 'platejs' ||
        node.moduleSpecifier.text.startsWith('platejs/') ||
        node.moduleSpecifier.text.startsWith('@platejs/'))
    ) {
      violations.push({
        file: normalized,
        fix: `Keep ${fileBasename} free of platejs imports (found '${node.moduleSpecifier.text}').`,
        invariant: 'comment-leaf-no-platejs',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      flags.commentComposer &&
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      (node.moduleSpecifier.text === './comment' ||
        node.moduleSpecifier.text === '@/registry/components/editor/comment')
    ) {
      violations.push({
        file: normalized,
        fix: 'Keep comment-composer.tsx strictly acyclic with no imports from comment.tsx.',
        invariant: 'comment-composer-acyclic',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      (flags.discussion || flags.discussionPanel) &&
      ts.isIdentifier(node) &&
      (node.text === 'pendingMountIds' || node.text === 'getPendingMountId')
    ) {
      violations.push({
        file: normalized,
        fix: 'Use PendingComment.id directly instead of synthesizing pendingMountIds WeakMaps.',
        invariant: 'discussion-no-pending-mount-weakmap',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      flags.commentCard &&
      ((ts.isFunctionDeclaration(node) &&
        node.name?.text === 'CommentCardHeader') ||
        (ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === 'CommentCardHeader'))
    ) {
      commentCardHeaderSource = node.getText(sourceFile);
    }

    if (
      (flags.commentCard || flags.discussionSuggestionCard) &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      node.tagName.text === 'CommentCardHeader'
    ) {
      rendersCommentCardHeader = true;
    }

    if (flags.discussionShared) {
      if (
        (ts.isFunctionDeclaration(node) &&
          node.name?.text === 'resolveDiscussionBlockBadge') ||
        (ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === 'resolveDiscussionBlockBadge')
      ) {
        resolveBlockBadgeSource = node.getText(sourceFile);
      }

      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        (ts.isStringLiteral(node.initializer) ||
          ts.isNoSubstitutionTemplateLiteral(node.initializer))
      ) {
        if (node.name.text === 'DISCUSSION_BLOCK_CLASS') {
          discussionBlockClassSource = node.initializer.text;
        } else if (node.name.text === 'DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS') {
          discussionBlockSlotClassSource = node.initializer.text;
        } else if (node.name.text === 'DISCUSSION_MARGIN_EXCLUDED_VARIANTS') {
          foundSharedMarginExcludedVariants = true;
          const css = node.initializer.text;
          for (const variant of ['select', 'ai', 'aiChat', 'none']) {
            if (!css.includes(`:not([data-variant="${variant}"])`)) {
              violations.push({
                file: normalized,
                fix: `Exclude [data-variant="${variant}"] in DISCUSSION_MARGIN_EXCLUDED_VARIANTS inside discussion-shared.ts so both DiscussionPopover and FloatingDiscussion keep variant exclusions intact.`,
                invariant: 'floating-discussion-reserve-margin-variants',
                line: lineOf(sourceFile, node),
              });
            }
          }
        }
      }
    }

    if (flags.discussionEntry) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'resolveDiscussionBlockBadge'
      ) {
        callsResolveBlockBadge = true;
      }
      if (ts.isIdentifier(node) && node.text === 'MessagesSquareIcon') {
        usesMessagesSquareIcon = true;
      }
    }

    if (
      (flags.discussionEntry || flags.lazyEditorKits) &&
      ts.isIdentifier(node)
    ) {
      if (node.text === 'DISCUSSION_BLOCK_CLASS') {
        usesDiscussionBlockClass = true;
      } else if (node.text === 'DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS') {
        usesDiscussionBlockSlotClass = true;
      }
    }

    if (flags.discussionPopover || flags.floatingDiscussion) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'usePendingCommentHandoff'
      ) {
        callsUsePendingCommentHandoff = true;
      }
      if (
        ts.isIdentifier(node) &&
        (node.text === 'submittingPendingRef' ||
          node.text === 'setSubmitHandoff')
      ) {
        hasLegacySubmitHandoffRef = true;
      }
    }

    if (
      flags.discussion &&
      ts.isIdentifier(node) &&
      (node.text === 'resolveDiscussionAnchorTop' ||
        node.text === 'layoutDiscussionMarginCards')
    ) {
      violations.push({
        file: normalized,
        fix: 'Remove superseded margin-layout helpers from discussion.tsx; floating-discussion-layout.ts owns margin anchor measurement and positioning.',
        invariant: 'discussion-no-dead-margin-helpers',
        line: lineOf(sourceFile, node),
      });
    }

    if (
      flags.floatingDiscussion &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'RESERVE_MARGIN' &&
      node.initializer
    ) {
      if (
        ts.isCallExpression(node.initializer) &&
        ts.isIdentifier(node.initializer.expression) &&
        node.initializer.expression.text === 'buildDiscussionMarginStyle'
      ) {
        callsBuildDiscussionMarginStyle = true;
      } else if (
        ts.isNoSubstitutionTemplateLiteral(node.initializer) ||
        ts.isStringLiteral(node.initializer)
      ) {
        const css = node.initializer.text;
        for (const variant of ['select', 'ai', 'aiChat', 'none']) {
          if (!css.includes(`:not([data-variant="${variant}"])`)) {
            violations.push({
              file: normalized,
              fix: `Build RESERVE_MARGIN via buildDiscussionMarginStyle from discussion-shared.ts and exclude [data-variant="${variant}"].`,
              invariant: 'floating-discussion-reserve-margin-variants',
              line: lineOf(sourceFile, node),
            });
          }
        }
      }
    }

    if (
      (flags.floatingDiscussion || flags.discussion) &&
      (((ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
        node.text.includes('data-comments-panel-')) ||
        (ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'observe' &&
          node.arguments.length > 0 &&
          ts.isPropertyAccessExpression(node.arguments[0]) &&
          node.arguments[0].name.text === 'body'))
    ) {
      violations.push({
        file: normalized,
        fix: 'Use runtime-owner-scoped useRegisterCommentsPanel instead of document.body MutationObserver or data-comments-panel-* DOM polling.',
        invariant: 'floating-discussion-no-body-panel-observer',
        line: lineOf(sourceFile, node),
      });
    }
  };

  const finalize = () => {
    if (flags.discussionShared && !foundSharedMarginExcludedVariants) {
      violations.push({
        file: normalized,
        fix: 'Define DISCUSSION_MARGIN_EXCLUDED_VARIANTS in discussion-shared.ts with :not([data-variant="select|ai|aiChat|none"]) exclusions.',
        invariant: 'floating-discussion-reserve-margin-variants',
        line: 1,
      });
    }

    if (flags.floatingDiscussion && !callsBuildDiscussionMarginStyle) {
      violations.push({
        file: normalized,
        fix: 'Build RESERVE_MARGIN via buildDiscussionMarginStyle from discussion-shared.ts so FloatingDiscussion shares margin variant exclusions and [data-document-column-align] with DiscussionPopover.',
        invariant: 'floating-discussion-reserve-margin-variants',
        line: 1,
      });
    }

    if (
      flags.commentCard &&
      (!commentCardHeaderSource ||
        !rendersCommentCardHeader ||
        !commentCardHeaderSource.includes('flex-nowrap') ||
        !commentCardHeaderSource.includes('items-baseline') ||
        !commentCardHeaderSource.includes('min-w-0') ||
        !commentCardHeaderSource.includes('truncate') ||
        !commentCardHeaderSource.includes('data-slot="discussion-card-header"'))
    ) {
      violations.push({
        file: normalized,
        fix: 'Keep CommentCardHeader in comment.tsx with single-line flex-nowrap, items-baseline, min-w-0, truncate, and data-slot="discussion-card-header", and render it in CommentMessageRow.',
        invariant: 'discussion-shared-card-header',
        line: 1,
      });
    }

    if (flags.discussionSuggestionCard && !rendersCommentCardHeader) {
      violations.push({
        file: normalized,
        fix: 'Render CommentCardHeader from comment.tsx inside SuggestionDiscussionCard instead of duplicating card header markup.',
        invariant: 'discussion-shared-card-header',
        line: 1,
      });
    }

    if (
      flags.discussionShared &&
      (!resolveBlockBadgeSource ||
        !resolveBlockBadgeSource.includes('visibleComments + cards') ||
        !resolveBlockBadgeSource.includes("'comment'") ||
        !resolveBlockBadgeSource.includes("'suggestion'") ||
        !resolveBlockBadgeSource.includes('changes shown inline') ||
        !discussionBlockClassSource.includes('block') ||
        /\bflex\b/.test(discussionBlockClassSource) ||
        !discussionBlockSlotClassSource.includes('sm:absolute') ||
        !discussionBlockSlotClassSource.includes('sm:@max-[36rem]:relative') ||
        !discussionBlockSlotClassSource.includes('sm:@max-[36rem]:h-px'))
    ) {
      violations.push({
        file: normalized,
        fix: 'Keep resolveDiscussionBlockBadge (counting visibleComments + cards with comment/suggestion icon and Edit/Diff tooltip), keep DISCUSSION_BLOCK_CLASS non-flex block flow (so floated wrapped images are never trapped by a flex BFC), and keep DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS using sm:absolute with sm:@max-[36rem] mobile collapse in discussion-shared.ts.',
        invariant: 'discussion-block-badge-contract',
        line: 1,
      });
    }

    if (
      flags.discussionEntry &&
      (!callsResolveBlockBadge ||
        usesMessagesSquareIcon ||
        !usesDiscussionBlockClass ||
        !usesDiscussionBlockSlotClass ||
        !sourceText.includes('data-count={badge.totalCount}') ||
        !sourceText.includes('extend-touch-target'))
    ) {
      violations.push({
        file: normalized,
        fix: 'Delegate block discussion badge derivation to resolveDiscussionBlockBadge (never re-introducing MessagesSquareIcon) and share DISCUSSION_BLOCK_CLASS / DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS from discussion-shared.ts while keeping data-count={badge.totalCount} and extend-touch-target.',
        invariant: 'discussion-block-badge-contract',
        line: 1,
      });
    }

    if (
      flags.lazyEditorKits &&
      (!usesDiscussionBlockClass || !usesDiscussionBlockSlotClass)
    ) {
      violations.push({
        file: normalized,
        fix: 'Share DISCUSSION_BLOCK_CLASS and DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS from discussion-shared.ts in lazy-editor-kits.tsx so narrow-container @max-[36rem] block badge collapse never drifts from discussion.tsx.',
        invariant: 'discussion-block-badge-contract',
        line: 1,
      });
    }

    if (
      (flags.discussionPopover || flags.floatingDiscussion) &&
      (!callsUsePendingCommentHandoff || hasLegacySubmitHandoffRef)
    ) {
      violations.push({
        file: normalized,
        fix: 'Use usePendingCommentHandoff from discussion-store.tsx across both DiscussionPopover and FloatingColumn instead of duplicating submit handoff state.',
        invariant: 'discussion-shared-submit-handoff',
        line: 1,
      });
    }
  };

  return { finalize, visitNode };
}
