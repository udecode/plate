import { sha256HexSync } from '../../internal/edge-crypto';
import {
  type ExtractedHeading,
  type ExtractedLink,
  type ExtractedLinksAndHeadings,
  type GitChecklistToggle,
  type GitSourceDocument,
  type GitSourcePatch,
  type GitSourcePatchResult,
  type GitSourceUnit,
  type ParseGitSourceOptions,
  type RfcChecklistItem,
  matchFenceClose,
  matchFenceOpen,
} from './gitsync-01';
import { stripCommonMarkCodeSpans } from './gitsync-02';
import { parseGitSourceDocument } from './gitsync-03';
import { patchFrontmatterRaw } from './gitsync-04';
import {
  computeUnifiedDiff,
  extractRfcChecklists,
  normalizeChecklistText,
  toggleChecklistLineInUnit,
} from './gitsync-05';

/**
 * Surgically toggles one RFC checklist item `[ ]` <-> `[x]` in place with conflict validation.
 */
export function patchChecklistItem(
  source: string,
  toggle: GitChecklistToggle,
  options?: ParseGitSourceOptions
): GitSourcePatchResult {
  const parsed = parseGitSourceDocument(source, options);
  return patchGitSourceDocument(parsed, {
    checklistToggles: [toggle],
    filePath: options?.filePath,
  });
}

/**
 * Applies revision-bound ordered edits (`frontmatterPatch`, `operations`, `checklistToggles`)
 * onto a parsed `GitSourceDocument` while emitting exact original bytes for untouched units.
 */
export function patchGitSourceDocument(
  parsed: GitSourceDocument,
  patch: GitSourcePatch
): GitSourcePatchResult {
  if (
    patch.expectedBaseSha256 &&
    patch.expectedBaseSha256 !== parsed.baseSourceSha256
  ) {
    return {
      code: 'base-sha-mismatch',
      detail: `Expected base SHA-256 ${patch.expectedBaseSha256}, got ${parsed.baseSourceSha256}`,
      ok: false,
    };
  }

  const unitMap = new Map<string, GitSourceUnit>();
  for (const unit of parsed.units) {
    unitMap.set(unit.id, unit);
  }

  const replacements = new Map<string, string>();
  const deletions = new Set<string>();
  const insertsAfter = new Map<
    string | null,
    Array<{ content: string; separatorBefore: string }>
  >();

  const allowOpaqueEdits = patch.allowOpaqueEdits === true;
  const frontmatterTargetedByOp = new Set<string>();

  for (const op of patch.operations ?? []) {
    if (!op || typeof op !== 'object') {
      return {
        code: 'invalid-operation',
        detail: 'Each patch operation must be a non-null object',
        ok: false,
      };
    }
    if (op.op === 'keep') {
      if (typeof op.unitId !== 'string' || !unitMap.has(op.unitId)) {
        return {
          code: 'unit-not-found',
          detail: `Unit "${String((op as { unitId?: unknown }).unitId)}" not found`,
          ok: false,
        };
      }
      continue;
    }
    if (op.op === 'replace') {
      if (typeof op.unitId !== 'string' || typeof op.content !== 'string') {
        return {
          code: 'invalid-operation',
          detail: 'Replace operation requires string unitId and content',
          ok: false,
        };
      }
      const targetUnit = unitMap.get(op.unitId);
      if (!targetUnit) {
        return {
          code: 'unit-not-found',
          detail: `Unit "${op.unitId}" not found`,
          ok: false,
        };
      }
      if (!allowOpaqueEdits && !targetUnit.editable) {
        return {
          code: 'opaque-unit-not-editable',
          detail: `Unit "${op.unitId}" (${targetUnit.kind}) is preserved as non-editable and cannot be replaced without allowOpaqueEdits`,
          ok: false,
        };
      }
      if (deletions.has(op.unitId)) {
        return {
          code: 'conflicting-unit-patch',
          detail: `Unit "${op.unitId}" cannot be both replaced and deleted`,
          ok: false,
        };
      }
      if (op.unitId === 'u_frontmatter') {
        frontmatterTargetedByOp.add(op.unitId);
      }
      replacements.set(op.unitId, op.content);
    } else if (op.op === 'delete') {
      if (typeof op.unitId !== 'string') {
        return {
          code: 'invalid-operation',
          detail: 'Delete operation requires string unitId',
          ok: false,
        };
      }
      const targetUnit = unitMap.get(op.unitId);
      if (!targetUnit) {
        return {
          code: 'unit-not-found',
          detail: `Unit "${op.unitId}" not found`,
          ok: false,
        };
      }
      if (!allowOpaqueEdits && !targetUnit.editable) {
        return {
          code: 'opaque-unit-not-editable',
          detail: `Unit "${op.unitId}" (${targetUnit.kind}) is preserved as non-editable and cannot be deleted without allowOpaqueEdits`,
          ok: false,
        };
      }
      if (replacements.has(op.unitId)) {
        return {
          code: 'conflicting-unit-patch',
          detail: `Unit "${op.unitId}" cannot be both replaced and deleted`,
          ok: false,
        };
      }
      if (op.unitId === 'u_frontmatter') {
        frontmatterTargetedByOp.add(op.unitId);
      }
      deletions.add(op.unitId);
    } else if (op.op === 'insert') {
      if (typeof op.content !== 'string') {
        return {
          code: 'invalid-operation',
          detail: 'Insert operation requires string content',
          ok: false,
        };
      }
      if (
        op.afterUnitId !== null &&
        (typeof op.afterUnitId !== 'string' || !unitMap.has(op.afterUnitId))
      ) {
        return {
          code: 'unit-not-found',
          detail: `Insert anchor "${String(op.afterUnitId)}" not found`,
          ok: false,
        };
      }
      // Keep leading frontmatter at offset 0: inserting with afterUnitId: null lands right after u_frontmatter when present.
      const anchor =
        op.afterUnitId === null &&
        parsed.frontmatter &&
        !deletions.has('u_frontmatter')
          ? 'u_frontmatter'
          : op.afterUnitId;
      const list = insertsAfter.get(anchor) ?? [];
      list.push({
        content: op.content,
        separatorBefore: op.separatorBefore ?? `${parsed.eol}${parsed.eol}`,
      });
      insertsAfter.set(anchor, list);
    } else {
      return {
        code: 'invalid-operation',
        detail: `Unsupported patch operation "${String((op as { op?: unknown }).op)}"`,
        ok: false,
      };
    }
  }

  // Frontmatter patch
  if (patch.frontmatterPatch) {
    if (!parsed.frontmatter) {
      return {
        code: 'frontmatter-missing',
        detail: 'Document has no leading frontmatter block to patch',
        ok: false,
      };
    }
    if (frontmatterTargetedByOp.has('u_frontmatter')) {
      return {
        code: 'conflicting-unit-patch',
        detail:
          'Cannot combine frontmatterPatch with an operation targeting u_frontmatter',
        ok: false,
      };
    }
    const fmRes = patchFrontmatterRaw(
      parsed.frontmatter,
      patch.frontmatterPatch
    );
    if (!fmRes.ok) {
      return {
        code: 'frontmatter-unsupported',
        detail: fmRes.error,
        ok: false,
      };
    }
    if (fmRes.raw !== parsed.frontmatter.raw) {
      replacements.set('u_frontmatter', fmRes.raw);
    }
  }

  // Checklist toggles
  const checklistPatchedUnitIds = new Set<string>();
  if (patch.checklistToggles && patch.checklistToggles.length > 0) {
    const items = extractRfcChecklists(parsed.source, {
      dialect: parsed.dialect,
    });
    const itemById = new Map<string, RfcChecklistItem>();
    for (const item of items) {
      itemById.set(item.id, item);
    }
    const perUnitToggles = new Map<
      string,
      Array<{ checked: boolean; offset: number }>
    >();
    for (const toggle of patch.checklistToggles) {
      if (
        !toggle ||
        typeof toggle !== 'object' ||
        typeof toggle.id !== 'string' ||
        typeof toggle.checked !== 'boolean'
      ) {
        return {
          code: 'invalid-operation',
          detail:
            'Checklist toggle entry must be an object with string id and boolean checked',
          ok: false,
        };
      }
      const item = itemById.get(toggle.id);
      if (!item) {
        return {
          code: 'checklist-not-found',
          detail: `Checklist item "${toggle.id}" not found`,
          ok: false,
        };
      }
      if (
        toggle.expectedText !== undefined &&
        normalizeChecklistText(toggle.expectedText) !== item.normalizedText
      ) {
        return {
          code: 'checklist-conflict',
          detail: `Checklist item "${toggle.id}" text changed since capture`,
          ok: false,
        };
      }
      if (
        toggle.expectedChecked !== undefined &&
        toggle.expectedChecked !== item.checked
      ) {
        return {
          code: 'checklist-conflict',
          detail: `Checklist item "${toggle.id}" state changed since capture`,
          ok: false,
        };
      }
      if (replacements.has(item.unitId) || deletions.has(item.unitId)) {
        return {
          code: 'conflicting-unit-patch',
          detail: `Cannot combine checklistToggle and unit replace/delete on unit "${item.unitId}"`,
          ok: false,
        };
      }
      const list = perUnitToggles.get(item.unitId) ?? [];
      list.push({ checked: toggle.checked, offset: item.unitLineOffset });
      perUnitToggles.set(item.unitId, list);
    }

    for (const [unitId, toggles] of perUnitToggles) {
      const unit = unitMap.get(unitId);
      if (!unit) continue;
      let nextRaw = unit.raw;
      for (const t of toggles) {
        nextRaw = toggleChecklistLineInUnit(nextRaw, t.offset, t.checked);
      }
      if (nextRaw !== unit.raw) {
        replacements.set(unitId, nextRaw);
        checklistPatchedUnitIds.add(unitId);
      }
    }
  }

  const normalizeInsertedEol = (text: string): string =>
    parsed.eol === '\r\n'
      ? text.replace(/\r?\n/g, '\r\n')
      : text.replace(/\r\n/g, '\n');

  const chunks: string[] = [];
  if (parsed.leadingPrefix) {
    chunks.push(parsed.leadingPrefix);
  }
  const patchedUnitIds: string[] = [];
  const unchangedUnitIds: string[] = [];
  const deletedUnitIds: string[] = [];
  let insertedCount = 0;

  // Inserts at start (afterUnitId === null, only when no surviving frontmatter)
  const leadingInserts = insertsAfter.get(null) ?? [];
  for (const ins of leadingInserts) {
    chunks.push(normalizeInsertedEol(ins.content));
    chunks.push(
      parsed.units.length > 0
        ? normalizeInsertedEol(ins.separatorBefore)
        : parsed.trailingNewline
          ? parsed.eol
          : ''
    );
    insertedCount += 1;
  }

  // Track last surviving unit index so deleting the trailing unit trims its orphaned blank separator
  let lastSurvivingIdx = -1;
  for (let i = parsed.units.length - 1; i >= 0; i -= 1) {
    if (!deletions.has(parsed.units[i].id)) {
      lastSurvivingIdx = i;
      break;
    }
  }

  for (let i = 0; i < parsed.units.length; i += 1) {
    const unit = parsed.units[i];
    const isDeleted = deletions.has(unit.id);
    const afterInserts = insertsAfter.get(unit.id) ?? [];
    const hasTrailingInsertsAfterThis =
      afterInserts.length > 0 ||
      parsed.units
        .slice(i + 1)
        .some((u) => (insertsAfter.get(u.id)?.length ?? 0) > 0);
    const effectiveSep =
      i === lastSurvivingIdx &&
      !hasTrailingInsertsAfterThis &&
      deletedUnitIds.length +
        parsed.units.slice(i + 1).filter((u) => deletions.has(u.id)).length >
        0 &&
      i < parsed.units.length - 1
        ? parsed.trailingNewline
          ? parsed.eol
          : ''
        : unit.separatorAfter;

    if (isDeleted) {
      deletedUnitIds.push(unit.id);
    } else if (replacements.has(unit.id)) {
      const replacementRaw = replacements.get(unit.id) ?? unit.raw;
      // Preserve exact EOLs for frontmatter/checklist edits that already preserve per-line EOLs
      const nextContent =
        unit.id === 'u_frontmatter' ||
        checklistPatchedUnitIds.has(unit.id) ||
        replacementRaw.includes('\r\n') ||
        parsed.eol === '\n'
          ? replacementRaw
          : normalizeInsertedEol(replacementRaw);
      chunks.push(nextContent);
      chunks.push(effectiveSep);
      if (nextContent !== unit.raw) {
        patchedUnitIds.push(unit.id);
      } else {
        unchangedUnitIds.push(unit.id);
      }
    } else {
      chunks.push(unit.raw);
      chunks.push(effectiveSep);
      unchangedUnitIds.push(unit.id);
    }

    for (const ins of afterInserts) {
      // Ensure previous chunk ends with a clean separator before splicing
      const prev = chunks.at(-1) ?? '';
      if (chunks.length > 0 && !prev.endsWith('\n')) {
        chunks.push(normalizeInsertedEol(ins.separatorBefore));
      } else if (chunks.length > 0 && prev === parsed.eol) {
        chunks.push(parsed.eol);
      }
      chunks.push(normalizeInsertedEol(ins.content));
      const hasMoreSurviving = parsed.units
        .slice(i + 1)
        .some((u) => !deletions.has(u.id));
      chunks.push(
        hasMoreSurviving
          ? normalizeInsertedEol(ins.separatorBefore)
          : parsed.trailingNewline
            ? parsed.eol
            : ''
      );
      insertedCount += 1;
    }
  }

  const content = (parsed.bom ? '\uFEFF' : '') + chunks.join('');
  const diff = computeUnifiedDiff(parsed.source, content, {
    filePath: patch.filePath,
  });

  return {
    bulkChangeWarning: diff.bulkChangeWarning,
    content,
    deletedUnitIds,
    diff,
    insertedCount,
    ok: true,
    patchedSha256: sha256HexSync(content),
    patchedUnitIds,
    unchangedUnitIds,
  };
}

/**
 * GitHub-compatible heading slugger: strips inline Markdown, preserves Unicode letters/digits
 * and consecutive hyphens (`a - b` -> `a---b`), and deduplicates against `usedSlugs`.
 */
export function githubSlug(heading: string, usedSlugs?: Set<string>): string {
  const plain = heading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(^|\s)__([^\s_](?:[^_]*[^\s_])?)__(?=\s|$)/g, '$1$2')
    .replace(/(^|\s)_([^\s_](?:[^_]*[^\s_])?)_(?=\s|$)/g, '$1$2')
    .replace(/(?:^|\s)[*~]+|[*~]+(?=\s|$)/g, (m) =>
      m.startsWith(' ') || m.startsWith('\t') ? m[0] : ''
    )
    .replace(/[*~]/g, '')
    .trim()
    .toLowerCase();

  let base = '';
  for (const ch of plain) {
    if (ch === ' ' || ch === '-') {
      base += '-';
    } else if (/[\p{L}\p{N}_]/u.test(ch)) {
      base += ch;
    }
  }

  if (!usedSlugs) return base;
  if (!usedSlugs.has(base)) {
    usedSlugs.add(base);
    return base;
  }
  let suffix = 1;
  while (usedSlugs.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${base}-${suffix}`;
  usedSlugs.add(unique);
  return unique;
}

/**
 * Extracts GitHub-slugged headings and Markdown/HTML/MDX links outside fenced and inline code.
 */
export function extractMarkdownLinksAndHeadings(
  source: string,
  options?: ParseGitSourceOptions
): ExtractedLinksAndHeadings {
  const parsed = parseGitSourceDocument(source, options);
  const headings: ExtractedHeading[] = [];
  const links: ExtractedLink[] = [];
  const usedSlugs = new Set<string>();

  for (const unit of parsed.units) {
    if (
      unit.kind === 'frontmatter' ||
      unit.kind === 'html-comment' ||
      unit.kind === 'mdx-esm'
    ) {
      continue;
    }

    if (unit.headingLevel !== undefined && unit.headingText !== undefined) {
      headings.push({
        level: unit.headingLevel,
        line: unit.startLine,
        slug: githubSlug(unit.headingText, usedSlugs),
        text: unit.headingText,
      });
    }

    if (unit.kind === 'reference-defs') {
      const refLines = unit.raw.split(/\r?\n/);
      for (let i = 0; i < refLines.length; i += 1) {
        const m = /^ {0,3}\[[^\]]+\]:\s*(?:<([^>\n]+)>|([^\s]+))/.exec(
          refLines[i]
        );
        if (m) {
          links.push({
            destination: (m[1] ?? m[2] ?? '').trim(),
            kind: 'reference-def',
            line: unit.startLine + i,
            raw: refLines[i],
          });
        }
      }
      continue;
    }

    const unitLines = unit.raw.split(/\r?\n/);
    let fence: { char: '`' | '~'; length: number } | null = null;
    const nonFencedLines: string[] = [];
    for (const line of unitLines) {
      if (fence) {
        if (matchFenceClose(line.trimStart(), fence)) fence = null;
        nonFencedLines.push('');
        continue;
      }
      const opened = matchFenceOpen(line.trimStart());
      if (opened) {
        fence = opened;
        nonFencedLines.push('');
        continue;
      }
      if (unit.editabilityReason === 'indented-code-block') {
        nonFencedLines.push('');
        continue;
      }
      nonFencedLines.push(line);
    }

    const joined = nonFencedLines.join('\n');
    const codeStripped = stripCommonMarkCodeSpans(joined);
    const lineAtOffset = (offset: number): number => {
      let count = 0;
      for (let k = 0; k < offset && k < joined.length; k += 1) {
        if (joined[k] === '\n') count += 1;
      }
      return unit.startLine + count;
    };

    // Extract single-line and multiline balanced Markdown links `[label](\n./target\n)` after CommonMark code-span stripping
    {
      let i = 0;
      while (i < codeStripped.length) {
        const ch = codeStripped[i];
        if (ch === '\\' && i + 1 < codeStripped.length) {
          i += 2;
          continue;
        }
        const isImage = ch === '!' && codeStripped[i + 1] === '[';
        if (ch === '[' || isImage) {
          const start = i;
          const bracketStart = isImage ? i + 1 : i;
          let j = bracketStart + 1;
          let depth = 1;
          while (j < codeStripped.length && depth > 0) {
            if (codeStripped[j] === '\\') {
              j += 2;
              continue;
            }
            if (codeStripped[j] === '[') depth += 1;
            else if (codeStripped[j] === ']') depth -= 1;
            j += 1;
          }
          if (depth === 0 && codeStripped[j] === '(') {
            let k = j + 1;
            while (
              k < codeStripped.length &&
              (codeStripped[k] === ' ' ||
                codeStripped[k] === '\t' ||
                codeStripped[k] === '\n' ||
                codeStripped[k] === '\r')
            ) {
              k += 1;
            }
            if (codeStripped[k] === '<') {
              const closeAngle = codeStripped.indexOf('>', k + 1);
              if (closeAngle !== -1) {
                const destination = joined.slice(k + 1, closeAngle).trim();
                const closeParen = codeStripped.indexOf(')', closeAngle + 1);
                if (closeParen !== -1 && destination.length > 0) {
                  links.push({
                    destination,
                    kind: isImage ? 'markdown-image' : 'markdown-link',
                    line: lineAtOffset(start),
                    raw: joined.slice(start, closeParen + 1),
                  });
                  i = closeParen + 1;
                  continue;
                }
              }
            } else {
              let parenDepth = 1;
              const destStart = k;
              let destEnd = -1;
              while (k < codeStripped.length && parenDepth > 0) {
                const c = codeStripped[k];
                if (c === '\\') {
                  k += 2;
                  continue;
                }
                if (c === '(') parenDepth += 1;
                else if (c === ')') {
                  parenDepth -= 1;
                  if (parenDepth === 0) {
                    if (destEnd === -1) destEnd = k;
                    break;
                  }
                } else if (
                  (c === ' ' || c === '\t' || c === '\n' || c === '\r') &&
                  parenDepth === 1 &&
                  destEnd === -1
                ) {
                  destEnd = k;
                }
                k += 1;
              }
              if (parenDepth === 0 && destEnd !== -1) {
                const destination = joined.slice(destStart, destEnd).trim();
                if (destination.length > 0) {
                  links.push({
                    destination,
                    kind: isImage ? 'markdown-image' : 'markdown-link',
                    line: lineAtOffset(start),
                    raw: joined.slice(start, k + 1),
                  });
                }
                i = k + 1;
                continue;
              }
            }
          }
        }
        i += 1;
      }
    }

    // Extract single-line and multiline HTML / MDX href & src attributes (including JSX string expressions) strictly inside each opening tag
    const withoutInlineCode = codeStripped;
    {
      let pos = 0;
      while (pos < withoutInlineCode.length) {
        const openIdx = withoutInlineCode.indexOf('<', pos);
        if (openIdx === -1) break;
        const tagMatch = /^<([A-Za-z][A-Za-z0-9._:-]*)(?=[\s/>])/.exec(
          withoutInlineCode.slice(openIdx)
        );
        if (!tagMatch) {
          pos = openIdx + 1;
          continue;
        }
        const tag = tagMatch[1].toLowerCase();
        // Scan to the matching `>` of this opening tag, respecting quotes and JSX `{...}`
        let cur = openIdx + tagMatch[0].length;
        let quote: '"' | "'" | null = null;
        let braceDepth = 0;
        let closeIdx = -1;
        while (cur < withoutInlineCode.length) {
          const ch = withoutInlineCode[cur];
          if (quote) {
            if (ch === '\\') {
              cur += 2;
              continue;
            }
            if (ch === quote) quote = null;
          } else if (ch === '"' || ch === "'") {
            quote = ch;
          } else if (ch === '{') {
            braceDepth += 1;
          } else if (ch === '}' && braceDepth > 0) {
            braceDepth -= 1;
          } else if (ch === '>' && braceDepth === 0) {
            closeIdx = cur;
            break;
          }
          cur += 1;
        }
        if (closeIdx === -1) {
          pos = openIdx + 1;
          continue;
        }
        const tagText = withoutInlineCode.slice(openIdx, closeIdx + 1);
        for (const attrMatch of tagText.matchAll(
          /\b(href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|\{\s*(?:"([^"]+)"|'([^']+)'|`([^`$\r\n]+)`)\s*\})/g
        )) {
          const attr = attrMatch[1];
          const dest = (
            attrMatch[2] ??
            attrMatch[3] ??
            attrMatch[4] ??
            attrMatch[5] ??
            attrMatch[6] ??
            ''
          ).trim();
          if (!dest) continue;
          const kind: ExtractedLink['kind'] =
            tag === 'a' && attr === 'href'
              ? 'html-a'
              : tag === 'img' && attr === 'src'
                ? 'html-img'
                : 'mdx-prop';
          links.push({
            destination: dest,
            kind,
            line: lineAtOffset(openIdx + (attrMatch.index ?? 0)),
            raw: attrMatch[0],
          });
        }
        pos = closeIdx + 1;
      }
    }
  }

  return { headings, links };
}
