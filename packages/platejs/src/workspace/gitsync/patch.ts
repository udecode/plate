import { sha256HexSync } from '../../internal/edge-crypto';
import { isRecord } from '../../internal/engine-kit';
import { computeUnifiedDiff } from './diff';
import { patchFrontmatterRaw } from './frontmatter';
import { parseGitSourceDocument } from './parse';
import {
  extractRfcChecklists,
  normalizeChecklistText,
  toggleChecklistLineInUnit,
} from './rfc-checklists';
import type {
  GitChecklistToggle,
  GitSourceDocument,
  GitSourcePatch,
  GitSourcePatchOp,
  GitSourcePatchResult,
  ParseGitSourceOptions,
} from './types';

type Refusal = Extract<GitSourcePatchResult, { ok: false }>;
type Insert = Readonly<{ content: string; separatorBefore: string }>;
/** What happens to each unit. Inserts are listed by the unit in front of them, or null at the start of the file. */
type Plan = Readonly<{
  deletions: Set<string>;
  inserts: Map<string | null, Insert[]>;
  replacements: Map<string, string>;
}>;

const FRONTMATTER = 'u_frontmatter';
const refuse = (code: Refusal['code'], detail: string): Refusal => ({
  code,
  detail,
  ok: false,
});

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

/** Adds one operation to the plan. It may come from a model or a request, so it can have any shape. */
function planOperation(
  op: GitSourcePatchOp,
  parsed: GitSourceDocument,
  plan: Plan,
  allowOpaqueEdits: boolean
): Refusal | null {
  const { deletions, inserts, replacements } = plan;
  if (!isRecord(op)) {
    const detail = 'Each patch operation must be a non-null object';
    return refuse('invalid-operation', detail);
  }
  const { op: kind } = op;
  if (!['delete', 'insert', 'keep', 'replace'].includes(kind)) {
    const detail = `Unsupported patch operation "${String(kind)}"`;
    return refuse('invalid-operation', detail);
  }
  const hasContent = op.op === 'insert' || op.op === 'replace';
  if (hasContent && typeof op.content !== 'string') {
    return refuse('invalid-operation', `${kind} needs string content`);
  }
  if (op.op !== 'insert' && typeof op.unitId !== 'string') {
    return refuse('invalid-operation', `${kind} needs a string unitId`);
  }
  const id = op.op === 'insert' ? op.afterUnitId : op.unitId;
  const unit = parsed.units.find((each) => each.id === id);
  if (op.op === 'insert') {
    if (!unit && id !== null) {
      return refuse('unit-not-found', `Insert anchor "${id}" not found`);
    }
    // The frontmatter stays in front of everything.
    const isBehindFrontmatter =
      id === null && parsed.frontmatter && !deletions.has(FRONTMATTER);
    const anchor = isBehindFrontmatter ? FRONTMATTER : id;
    const { content, separatorBefore = parsed.eol.repeat(2) } = op;
    const list = inserts.get(anchor) ?? [];
    inserts.set(anchor, [...list, { content, separatorBefore }]);
    return null;
  }
  if (!unit) return refuse('unit-not-found', `Unit "${id}" not found`);
  if (op.op === 'keep') return null;
  if (!allowOpaqueEdits && !unit.editable) {
    return refuse(
      'opaque-unit-not-editable',
      `Unit "${unit.id}" (${unit.kind}) is preserved as non-editable, so ${kind} needs allowOpaqueEdits`
    );
  }
  if ((op.op === 'delete' ? replacements : deletions).has(unit.id)) {
    const detail = `Unit "${unit.id}" cannot be both replaced and deleted`;
    return refuse('conflicting-unit-patch', detail);
  }
  if (op.op === 'delete') {
    deletions.add(unit.id);
    return null;
  }
  // Content that brings its own CRLF is taken as it is.
  const { content } = op;
  const isReady = content.includes('\r\n');
  const text = isReady ? content : content.replaceAll('\n', parsed.eol);
  replacements.set(unit.id, text);
  return null;
}

function planFrontmatter(
  { frontmatter }: GitSourceDocument,
  patch: NonNullable<GitSourcePatch['frontmatterPatch']>,
  { deletions, replacements }: Plan
): Refusal | null {
  if (!frontmatter) {
    const detail = 'Document has no leading frontmatter block to patch';
    return refuse('frontmatter-missing', detail);
  }
  if (deletions.has(FRONTMATTER) || replacements.has(FRONTMATTER)) {
    return refuse(
      'conflicting-unit-patch',
      `Cannot combine frontmatterPatch with an operation targeting ${FRONTMATTER}`
    );
  }
  const patched = patchFrontmatterRaw(frontmatter, patch);
  if (!patched.ok) return refuse('frontmatter-unsupported', patched.error);
  replacements.set(FRONTMATTER, patched.raw);
  return null;
}

function planToggles(
  parsed: GitSourceDocument,
  toggles: readonly GitChecklistToggle[],
  { deletions, replacements }: Plan
): Refusal | null {
  const { dialect, source, units } = parsed;
  const items = new Map(
    extractRfcChecklists(source, { dialect }).map((item) => [item.id, item])
  );
  const toggled = new Map<string, string>();
  for (const toggle of toggles) {
    const isValid =
      isRecord(toggle) &&
      typeof toggle.id === 'string' &&
      typeof toggle.checked === 'boolean';
    if (!isValid) {
      const detail = 'A checklist toggle needs a string id and boolean checked';
      return refuse('invalid-operation', detail);
    }
    const { checked, expectedChecked, expectedText, id } = toggle;
    const item = items.get(id);
    if (!item) {
      const detail = `Checklist item "${id}" not found`;
      return refuse('checklist-not-found', detail);
    }
    const isTextKept =
      expectedText === undefined ||
      normalizeChecklistText(expectedText) === item.normalizedText;
    const isStateKept = (expectedChecked ?? item.checked) === item.checked;
    if (!isTextKept || !isStateKept) {
      const what = isTextKept ? 'state' : 'text';
      const detail = `Checklist item "${id}" ${what} changed since capture`;
      return refuse('checklist-conflict', detail);
    }
    const { unitId, unitLineOffset } = item;
    if (replacements.has(unitId) || deletions.has(unitId)) {
      const detail = `Cannot combine checklistToggle and unit replace/delete on unit "${unitId}"`;
      return refuse('conflicting-unit-patch', detail);
    }
    const raw =
      toggled.get(unitId) ?? units.find((unit) => unit.id === unitId)?.raw;
    if (raw === undefined) continue;
    toggled.set(
      unitId,
      toggleChecklistLineInUnit(raw, unitLineOffset, checked)
    );
  }
  for (const [unitId, raw] of toggled) replacements.set(unitId, raw);
  return null;
}

/**
 * Applies revision-bound ordered edits (`frontmatterPatch`, `operations`, `checklistToggles`)
 * onto a parsed `GitSourceDocument` while emitting exact original bytes for untouched units.
 */
export function patchGitSourceDocument(
  parsed: GitSourceDocument,
  patch: GitSourcePatch
): GitSourcePatchResult {
  const { baseSourceSha256, eol, units } = parsed;
  const { expectedBaseSha256 } = patch;
  const toggles = patch.checklistToggles ?? [];
  if (expectedBaseSha256 && expectedBaseSha256 !== baseSourceSha256) {
    const detail = `Expected base SHA-256 ${expectedBaseSha256}, got ${baseSourceSha256}`;
    return refuse('base-sha-mismatch', detail);
  }
  const plan: Plan = {
    deletions: new Set(),
    inserts: new Map(),
    replacements: new Map(),
  };
  const allowOpaqueEdits = patch.allowOpaqueEdits === true;
  for (const op of patch.operations ?? []) {
    const refusal = planOperation(op, parsed, plan, allowOpaqueEdits);
    if (refusal) return refusal;
  }
  const refusal =
    (patch.frontmatterPatch &&
      planFrontmatter(parsed, patch.frontmatterPatch, plan)) ||
    (toggles.length > 0 && planToggles(parsed, toggles, plan));
  if (refusal) return refusal;

  const { deletions, inserts, replacements } = plan;
  const withEol = (text: string) => text.replaceAll(/\r?\n/g, eol);
  const fileEnd = parsed.trailingNewline ? eol : '';
  const lastKept = units.findLastIndex((unit) => !deletions.has(unit.id));
  const lastInsert = units.findLastIndex((unit) => inserts.has(unit.id));
  const patchedUnitIds: string[] = [];
  const unchangedUnitIds: string[] = [];
  const chunks = parsed.leadingPrefix ? [parsed.leadingPrefix] : [];
  let insertedCount = 0;
  const addInserts = (anchor: string | null, hasMore: boolean) => {
    for (const { content, separatorBefore } of inserts.get(anchor) ?? []) {
      const separator = withEol(separatorBefore);
      const previous = chunks.at(-1);
      if (anchor !== null && previous !== undefined) {
        if (!previous.endsWith('\n')) chunks.push(separator);
        else if (previous === eol) chunks.push(eol);
      }
      chunks.push(withEol(content), hasMore ? separator : fileEnd);
      insertedCount += 1;
    }
  };

  addInserts(null, units.length > 0);
  for (const [index, { id, raw, separatorAfter }] of units.entries()) {
    if (!deletions.has(id)) {
      const next = replacements.get(id) ?? raw;
      (next === raw ? unchangedUnitIds : patchedUnitIds).push(id);
      // The blank lines in front of a deleted end go with it.
      const isNewEnd =
        index === lastKept && index < units.length - 1 && lastInsert < index;
      chunks.push(next, isNewEnd ? fileEnd : separatorAfter);
    }
    addInserts(id, index < lastKept);
  }

  const content = (parsed.bom ? '\uFEFF' : '') + chunks.join('');
  const diff = computeUnifiedDiff(parsed.source, content, {
    filePath: patch.filePath,
  });
  return {
    bulkChangeWarning: diff.bulkChangeWarning,
    content,
    deletedUnitIds: units.flatMap(({ id }) => (deletions.has(id) ? id : [])),
    diff,
    insertedCount,
    ok: true,
    patchedSha256: sha256HexSync(content),
    patchedUnitIds,
    unchangedUnitIds,
  };
}
