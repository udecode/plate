import fs from 'node:fs';
import path from 'node:path';

import type { UiOverlayViolation } from './ast-helpers.mts';
import { normalizeCommentDiscussionParitySource } from './parity-normalize.mts';
import {
  COMMENT_DISCUSSION_CANONICAL_ROOT,
  COMMENT_DISCUSSION_MIRROR_MODULES,
  COMMENT_DISCUSSION_TEMPLATE_ROOTS,
  CORE_UI_MIRROR_MODULES,
  CORE_UI_TEMPLATE_ROOTS,
} from './targets.mts';

export { normalizeCommentDiscussionParitySource };

function splitLeadingImportsAndBody(source: string): Readonly<{
  body: string;
  head: string;
}> {
  const lines = source.split('\n');
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (
      !trimmed ||
      trimmed.startsWith("'use ") ||
      trimmed.startsWith('"use ') ||
      trimmed.startsWith('//')
    ) {
      i += 1;
      continue;
    }
    if (trimmed.startsWith('import ')) {
      while (
        i < lines.length &&
        !lines[i].includes(';') &&
        !/['"][^'"]+['"]\s*$/.test(lines[i])
      ) {
        i += 1;
      }
      i += 1;
      continue;
    }
    break;
  }

  return {
    body: lines.slice(i).join('\n'),
    head: lines.slice(0, i).join('\n'),
  };
}

export function checkTemplateMirrorParity(
  rootDir: string,
  readSource: (rel: string) => string | null,
  violations: UiOverlayViolation[]
): void {
  const normalizedByRaw = new Map<string, string>();
  const getNormalizedParity = (rel: string, raw: string): string => {
    const key = `${rel.endsWith('.tsx') ? 'tsx' : 'ts'}\0${raw}`;
    let cached = normalizedByRaw.get(key);
    if (cached === undefined) {
      cached = normalizeCommentDiscussionParitySource(rel, raw);
      normalizedByRaw.set(key, cached);
    }
    return cached;
  };

  const parityMatches = (
    canonicalRel: string,
    rawCanonical: string,
    mirrorRel: string,
    rawMirror: string
  ): boolean => {
    if (rawMirror === rawCanonical) return true;

    const canonicalParts = splitLeadingImportsAndBody(rawCanonical);
    const mirrorParts = splitLeadingImportsAndBody(rawMirror);
    if (canonicalParts.body === mirrorParts.body) {
      return (
        getNormalizedParity(canonicalRel, canonicalParts.head) ===
        getNormalizedParity(mirrorRel, mirrorParts.head)
      );
    }

    return (
      getNormalizedParity(mirrorRel, rawMirror) ===
      getNormalizedParity(canonicalRel, rawCanonical)
    );
  };

  const canonicalRaw = new Map<string, string>();
  for (const moduleName of COMMENT_DISCUSSION_MIRROR_MODULES) {
    const canonicalRel = `${COMMENT_DISCUSSION_CANONICAL_ROOT}/${moduleName}`;
    const raw = readSource(canonicalRel);
    if (raw === null) {
      violations.push({
        file: canonicalRel,
        fix: `Restore missing canonical comment/discussion module ${canonicalRel}.`,
        invariant: 'comment-discussion-module-completeness',
        line: 1,
      });
      continue;
    }
    canonicalRaw.set(moduleName, raw);
  }

  for (const templateRoot of COMMENT_DISCUSSION_TEMPLATE_ROOTS) {
    if (!fs.existsSync(path.join(rootDir, templateRoot))) continue;

    for (const moduleName of COMMENT_DISCUSSION_MIRROR_MODULES) {
      const mirrorRel = `${templateRoot}/${moduleName}`;
      const rawMirror = readSource(mirrorRel);
      if (rawMirror === null) {
        violations.push({
          file: mirrorRel,
          fix: `Sync missing comment/discussion module ${moduleName} into ${templateRoot}.`,
          invariant: 'comment-discussion-module-completeness',
          line: 1,
        });
        continue;
      }

      const rawCanonical = canonicalRaw.get(moduleName);
      if (rawCanonical === undefined) continue;

      if (
        !parityMatches(
          `${COMMENT_DISCUSSION_CANONICAL_ROOT}/${moduleName}`,
          rawCanonical,
          mirrorRel,
          rawMirror
        )
      ) {
        violations.push({
          file: mirrorRel,
          fix: `Sync ${mirrorRel} with ${COMMENT_DISCUSSION_CANONICAL_ROOT}/${moduleName} (semantic drift detected beyond mechanical sync:plate transforms).`,
          invariant: 'comment-discussion-template-parity',
          line: 1,
        });
      }
    }
  }

  const coreUiCanonicalRaw = new Map<string, string>();
  for (const mod of CORE_UI_MIRROR_MODULES) {
    const raw = readSource(`apps/www/src/registry/${mod.canonical}`);
    if (raw !== null) coreUiCanonicalRaw.set(mod.template, raw);
  }

  for (const templateRoot of CORE_UI_TEMPLATE_ROOTS) {
    if (!fs.existsSync(path.join(rootDir, templateRoot))) continue;

    for (const mod of CORE_UI_MIRROR_MODULES) {
      const mirrorRel = `${templateRoot}/${mod.template}`;
      const rawMirror = readSource(mirrorRel);
      if (rawMirror === null) continue;

      const rawCanonical = coreUiCanonicalRaw.get(mod.template);
      if (rawCanonical === undefined) continue;

      if (
        !parityMatches(
          `apps/www/src/registry/${mod.canonical}`,
          rawCanonical,
          mirrorRel,
          rawMirror
        )
      ) {
        violations.push({
          file: mirrorRel,
          fix: `Sync ${mirrorRel} with apps/www/src/registry/${mod.canonical} (semantic drift detected beyond mechanical sync:plate transforms).`,
          invariant: 'core-ui-template-parity',
          line: 1,
        });
      }
    }
  }
}
