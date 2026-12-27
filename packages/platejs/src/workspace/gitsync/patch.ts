import { sha256HexSync } from '../../internal/edge-crypto';
import { computeUnifiedDiff } from './diff';
import { patchFrontmatterRaw } from './frontmatter';
import {
  matchFenceClose,
  matchFenceOpen,
  splitLinesPreservingOffsets,
} from './markdown';
import { parseGitSourceDocument } from './parse';
import type {
  GitChecklistToggle,
  GitSourceDocument,
  GitSourcePatch,
  GitSourcePatchResult,
  GitSourceUnit,
  ParseGitSourceOptions,
  RfcChecklistItem,
  RfcReadinessSummary,
} from './types';

const CHECKLIST_LINE_RE =
  /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)\[([ xX])\]([ \t]+)(.*)$/;

function normalizeChecklistText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/**
 * Extracts GFM RFC spec checklist items across markdown units while skipping frontmatter,
 * fenced code (including fences opening after list markers), 4-space indented code, MDX islands, and HTML comments.
 * Assigns stable IDs from `(sectionPath, normalizedText, occurrence)`.
 */
export function extractRfcChecklists(
  source: string,
  options?: ParseGitSourceOptions
): readonly RfcChecklistItem[] {
  const parsed = parseGitSourceDocument(source, options);
  const items: RfcChecklistItem[] = [];
  const occurrenceCounts = new Map<string, number>();

  for (const unit of parsed.units) {
    if (unit.kind !== 'markdown') continue;
    const unitLines = unit.raw.split(/\r?\n/);
    let fence: { char: '`' | '~'; length: number } | null = null;
    let inHtmlComment = false;

    for (let offset = 0; offset < unitLines.length; offset += 1) {
      const rawLine = unitLines[offset];
      if (inHtmlComment) {
        if (rawLine.includes('-->')) inHtmlComment = false;
        continue;
      }
      if (fence) {
        if (matchFenceClose(rawLine.trimStart(), fence)) fence = null;
        continue;
      }
      const trimmedLead = rawLine.trimStart();
      const leadSpaces = rawLine.length - trimmedLead.length;
      const listStripped = trimmedLead.replace(
        /^(?:[-*+]|\d{1,9}[.)])[ \t]+/,
        ''
      );
      const openedFence =
        matchFenceOpen(trimmedLead) ??
        (listStripped !== trimmedLead ? matchFenceOpen(listStripped) : null);
      if (openedFence) {
        fence = openedFence;
        continue;
      }
      if (trimmedLead.startsWith('<!--')) {
        if (!trimmedLead.includes('-->')) inHtmlComment = true;
        continue;
      }
      // Skip 4-space indented code blocks at top-level (not nested list items)
      if (
        unit.editabilityReason === 'indented-code-block' ||
        (offset === 0 && leadSpaces >= 4)
      ) {
        continue;
      }

      const match = CHECKLIST_LINE_RE.exec(rawLine);
      if (!match) continue;

      const indent = match[1];
      const marker = match[2];
      const checked = match[4].toLowerCase() === 'x';
      const text = match[6];
      const normalizedText = normalizeChecklistText(text);
      const sectionKey = `${unit.sectionPath.join(' > ')}\0${normalizedText}`;
      const occurrence = occurrenceCounts.get(sectionKey) ?? 0;
      occurrenceCounts.set(sectionKey, occurrence + 1);

      const id = `chk_${sha256HexSync(`${sectionKey}\0${occurrence}`).slice(0, 12)}`;
      const fileRefs = Array.from(text.matchAll(/@file:([^\s`'")\]]+)/g)).map(
        (m) => m[1]
      );
      const issueRefs = Array.from(text.matchAll(/(?:^|[\s(])(#[0-9]+)/g)).map(
        (m) => m[1]
      );
      const ownerRefs = Array.from(
        text.matchAll(/owner:(@[A-Za-z0-9_-]+)/g)
      ).map((m) => m[1]);

      items.push({
        checked,
        fileRefs,
        id,
        indent,
        issueRefs,
        line: unit.startLine + offset,
        marker,
        normalizedText,
        occurrence,
        ownerRefs,
        rawLine,
        sectionPath: unit.sectionPath,
        text,
        unitId: unit.id,
        unitLineOffset: offset,
      });
    }
  }

  return items;
}

/** Evaluates compute rfc readiness in the GitSync markdown span, conflict, and vault sync engine. */
export function computeRfcReadiness(
  items: readonly RfcChecklistItem[]
): RfcReadinessSummary {
  const total = items.length;
  const checked = items.filter((item) => item.checked).length;
  const open = total - checked;
  return {
    checked,
    completionPercent: total === 0 ? 100 : Math.round((checked / total) * 100),
    open,
    ready: total > 0 && open === 0,
    total,
  };
}

function toggleChecklistLineInUnit(
  unitRaw: string,
  unitLineOffset: number,
  checked: boolean
): string {
  const split = splitLinesPreservingOffsets(unitRaw);
  const target = split[unitLineOffset];
  if (!target) return unitRaw;
  const match = CHECKLIST_LINE_RE.exec(target.text);
  if (!match) return unitRaw;
  const currentChecked = match[4].toLowerCase() === 'x';
  if (currentChecked === checked) return unitRaw;
  const mark = checked ? 'x' : ' ';
  const nextText = `${match[1]}${match[2]}${match[3]}[${mark}]${match[5]}${match[6]}`;
  return split
    .map(
      (line, idx) => (idx === unitLineOffset ? nextText : line.text) + line.eol
    )
    .join('');
}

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
