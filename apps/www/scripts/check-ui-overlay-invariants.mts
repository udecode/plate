import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from '@typescript/typescript6';

import {
  getNamedFunctionBody,
  type UiOverlayViolation,
} from './ui-overlay-invariants/ast-helpers.mts';
import { createDiscussionChecks } from './ui-overlay-invariants/check-discussion.mts';
import { createMenuAndLinkChecks } from './ui-overlay-invariants/check-menus-and-links.mts';
import {
  checkTwAnimateStylesheet,
  createPopupAndTooltipChecks,
} from './ui-overlay-invariants/check-popups-and-tooltips.mts';
import { createPortalChecks } from './ui-overlay-invariants/check-portals.mts';
import { createSuggestionChecks } from './ui-overlay-invariants/check-suggestions.mts';
import { createToolbarChecks } from './ui-overlay-invariants/check-toolbars.mts';
import {
  collectGuardedUiOverlayFiles,
  getFileRuleFlags,
  getFileRuleProfileKey,
  normalizeTemplateWebPath,
} from './ui-overlay-invariants/file-flags.mts';
import {
  checkTemplateMirrorParity,
  normalizeCommentDiscussionParitySource,
} from './ui-overlay-invariants/parity.mts';
import { GENERIC_EDITOR_QUICK_TRIGGER_RE } from './ui-overlay-invariants/targets.mts';

export type { UiOverlayViolation };
export { normalizeCommentDiscussionParitySource };

export function checkUiOverlaySource(
  filePath: string,
  sourceText: string
): UiOverlayViolation[] {
  const normalized = normalizeTemplateWebPath(filePath.replaceAll('\\', '/'));
  const flags = getFileRuleFlags(normalized);

  if (flags.twAnimateStylesheet) {
    return checkTwAnimateStylesheet(normalized, sourceText);
  }

  if (
    !flags.explicitTarget &&
    !GENERIC_EDITOR_QUICK_TRIGGER_RE.test(sourceText)
  ) {
    return [];
  }

  const sourceFile = ts.createSourceFile(
    normalized,
    sourceText,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX
  );
  const violations: UiOverlayViolation[] = [];
  const portalChecks = createPortalChecks(
    normalized,
    flags,
    sourceFile,
    sourceText,
    violations
  );
  const popupChecks = createPopupAndTooltipChecks(
    normalized,
    flags,
    sourceFile,
    sourceText,
    violations
  );
  const toolbarChecks = createToolbarChecks(
    normalized,
    flags,
    sourceFile,
    sourceText,
    violations
  );
  const menuAndLinkChecks = createMenuAndLinkChecks(
    normalized,
    flags,
    sourceFile,
    violations
  );
  const suggestionChecks = createSuggestionChecks(
    normalized,
    flags,
    sourceFile,
    sourceText,
    violations
  );
  const discussionChecks = createDiscussionChecks(
    normalized,
    flags,
    sourceFile,
    sourceText,
    violations
  );

  let fixedToolbarDepth = 0;

  const visit = (node: ts.Node) => {
    const namedFnBody = getNamedFunctionBody(node);

    portalChecks.visitNode(node, namedFnBody);
    popupChecks.visitNode(node, namedFnBody);
    toolbarChecks.visitNode(node, namedFnBody, fixedToolbarDepth);
    menuAndLinkChecks.visitNode(node, namedFnBody);
    suggestionChecks.visitNode(node);
    discussionChecks.visitNode(node);

    if (
      toolbarChecks.hasFixedToolbarTag &&
      ts.isJsxElement(node) &&
      ts.isIdentifier(node.openingElement.tagName) &&
      node.openingElement.tagName.text === 'FixedToolbar'
    ) {
      fixedToolbarDepth += 1;
      for (const child of node.children) {
        visit(child);
      }
      fixedToolbarDepth -= 1;
      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  portalChecks.finalize();
  popupChecks.finalize();
  toolbarChecks.finalize();
  menuAndLinkChecks.finalize();
  suggestionChecks.finalize();
  discussionChecks.finalize();

  return violations;
}

function runUiOverlayInvariants(rootDir: string): Readonly<{
  checkedCount: number;
  violations: UiOverlayViolation[];
}> {
  const guardedFiles = collectGuardedUiOverlayFiles(rootDir);
  const violations: UiOverlayViolation[] = [];
  const sourceCache = new Map<string, string | null>();
  const checkedByProfileAndSource = new Map<string, UiOverlayViolation[]>();

  const readSource = (rel: string): string | null => {
    const cached = sourceCache.get(rel);
    if (cached !== undefined) return cached;
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) {
      sourceCache.set(rel, null);
      return null;
    }
    const content = fs.readFileSync(abs, 'utf-8');
    sourceCache.set(rel, content);
    return content;
  };

  for (const rel of guardedFiles) {
    const sourceText = readSource(rel);
    if (sourceText === null) continue;

    const normalized = normalizeTemplateWebPath(rel.replaceAll('\\', '/'));
    const flags = getFileRuleFlags(normalized);

    if (
      !flags.twAnimateStylesheet &&
      !flags.explicitTarget &&
      !GENERIC_EDITOR_QUICK_TRIGGER_RE.test(sourceText)
    ) {
      continue;
    }

    const memoKey = `${getFileRuleProfileKey(flags, normalized)}\0${sourceText}`;
    let fileViolations = checkedByProfileAndSource.get(memoKey);
    if (fileViolations === undefined) {
      fileViolations = checkUiOverlaySource(rel, sourceText);
      checkedByProfileAndSource.set(memoKey, fileViolations);
    }

    for (const v of fileViolations) {
      violations.push(v.file === normalized ? v : { ...v, file: normalized });
    }
  }

  checkTemplateMirrorParity(rootDir, readSource, violations);

  return { checkedCount: guardedFiles.length, violations };
}

export function checkUiOverlayInvariants(
  rootDir: string
): UiOverlayViolation[] {
  return runUiOverlayInvariants(rootDir).violations;
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../..'
  );
  const { checkedCount, violations } = runUiOverlayInvariants(rootDir);

  if (violations.length > 0) {
    for (const v of violations) {
      console.error(
        `[ui-overlay-invariants:${v.invariant}] ${v.file}:${v.line}\n  Fix: ${v.fix}`
      );
    }
    process.exit(1);
  }

  console.log(
    `ui-overlay-invariants: ok (${checkedCount} guarded files verified)`
  );
}
