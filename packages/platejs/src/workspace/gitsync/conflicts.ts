import {
  type FieldValue,
  parseFrontmatterFields,
  patchFrontmatterRaw,
  readFieldValue,
} from './frontmatter';
import { pairEqualItems } from './lcs';
import { parseGitSourceDocument } from './parse';
import type {
  GitFrontmatterBlock,
  GitFrontmatterPatch,
  GitSourceUnit,
  GitSyncConflictReport,
  GitSyncUnitConflict,
  ParseGitSourceOptions,
} from './types';

const MAX_LCS_CELLS = 1_000_000;

/** One of the two edited files, next to the units of the base file. */
type Side = {
  /** The first unit that is not merged yet. */
  at: number;
  /** For each base unit, where the next unchanged unit behind it is. */
  ends: readonly number[];
  /** Where each unchanged base unit is. */
  places: ReadonlyMap<number, number>;
  units: readonly GitSourceUnit[];
};
function alignSide(
  base: readonly GitSourceUnit[],
  units: readonly GitSourceUnit[]
): Side {
  const digests = [base, units].map((list) =>
    list.map(({ rawDigest }) => rawDigest)
  );
  const places = new Map(pairEqualItems(digests[0], digests[1], MAX_LCS_CELLS));
  const ends: number[] = [];
  let end = units.length;
  for (let index = base.length - 1; index >= 0; index -= 1) {
    ends[index] = end;
    end = places.get(index) ?? end;
  }
  return { at: 0, ends, places, units };
}
/** Takes the units that were added in front of `end`. */
function takeAdded(side: Side, end = side.at): readonly GitSourceUnit[] {
  const added = side.units.slice(side.at, end);
  side.at += added.length;
  return added;
}
/** Takes what the file has in place of a base unit, or nothing when it is deleted. */
function takeVersion(side: Side, index: number): GitSourceUnit | undefined {
  const end = side.places.has(index) ? side.at + 1 : side.ends[index];
  const unit = side.at < end ? side.units[side.at] : undefined;
  if (unit) side.at += 1;
  return unit;
}

/** The patch that turns one header into another, or null when it has to touch a field that is not editable. */
function diffFrontmatter(
  base: GitFrontmatterBlock,
  next: GitFrontmatterBlock
): Required<GitFrontmatterPatch> | null {
  const [before, after] = [base, next].map(
    (block) =>
      new Map(parseFrontmatterFields(block).map((field) => [field.key, field]))
  );
  const set: Array<[string, FieldValue]> = [];
  for (const [key, field] of after) {
    if (field.rawValue === before.get(key)?.rawValue) continue;
    if (!field.editable) return null;
    set.push([key, readFieldValue(field)]);
  }
  const remove = [...before.keys()].filter((key) => !after.has(key));
  return { remove, set: Object.fromEntries(set) };
}
/** Merges two edits of one header by key. Returns null when both change a key, or a comment or the order of keys. */
function mergeFrontmatter(
  base: GitFrontmatterBlock,
  local: GitFrontmatterBlock,
  remote: GitFrontmatterBlock
): string | null {
  const apply = (block: GitFrontmatterBlock, patch: GitFrontmatterPatch) => {
    const patched = patchFrontmatterRaw(block, patch);
    return patched.ok ? patched.raw : null;
  };
  const ours = diffFrontmatter(base, local);
  const theirs = diffFrontmatter(base, remote);
  if (!ours || !theirs) return null;
  const rawValues = [local, remote].map(
    (block) =>
      new Map(
        parseFrontmatterFields(block).map(({ key, rawValue }) => [
          key,
          rawValue,
        ])
      )
  );
  const ourKeys = new Set([...ours.remove, ...Object.keys(ours.set)]);
  const hasClash = [...theirs.remove, ...Object.keys(theirs.set)].some(
    (key) => ourKeys.has(key) && rawValues[0].get(key) !== rawValues[1].get(key)
  );
  if (hasClash) return null;
  if (apply(base, theirs) === remote.raw) return apply(local, theirs);
  if (apply(base, ours) === local.raw) return apply(remote, ours);
  return null;
}

/**
 * GitBook-style 3-way unit conflict detector using LCS alignment over `rawDigest`
 * plus key-level 3-way merge on frontmatter units.
 */
export function detectGitSyncConflicts(
  baseSource: string,
  localSource: string,
  remoteSource: string,
  options?: ParseGitSourceOptions
): GitSyncConflictReport {
  const isLocalFinal =
    remoteSource === baseSource || remoteSource === localSource;
  if (isLocalFinal || localSource === baseSource) {
    const autoMergedContent = isLocalFinal ? localSource : remoteSource;
    const { units } = parseGitSourceDocument(autoMergedContent, options);
    return {
      autoMergedContent,
      autoMergedUnits: units.length,
      conflicts: [],
      hasConflicts: false,
    };
  }

  const [base, local, remote] = [baseSource, localSource, remoteSource].map(
    (source) => parseGitSourceDocument(source, options)
  );
  const { eol } = base;
  const blankLine = eol + eol;
  const ours = alignSide(base.units, local.units);
  const theirs = alignSide(base.units, remote.units);
  const conflicts: GitSyncUnitConflict[] = [];
  let merged = base.leadingPrefix;
  let autoMergedUnits = 0;
  const merge = (
    unit: Pick<GitSourceUnit, 'raw' | 'separatorAfter'> | undefined
  ) => {
    autoMergedUnits += 1;
    if (!unit) return;
    const hasBlankLine = merged.endsWith('\n\n') || merged.endsWith('\n\r\n');
    if (merged && !hasBlankLine) {
      merged += merged.endsWith('\n') ? eol : blankLine;
    }
    merged += unit.raw + unit.separatorAfter;
  };
  /** Merges what both sides added in one place. What both added there counts once. */
  const mergeAdded = (
    ourAdded: readonly GitSourceUnit[],
    theirAdded: readonly GitSourceUnit[]
  ) => {
    const digests = new Set(ourAdded.map(({ rawDigest }) => rawDigest));
    for (const unit of ourAdded) merge(unit);
    for (const unit of theirAdded) {
      if (!digests.has(unit.rawDigest)) merge(unit);
    }
  };

  for (const [index, unit] of base.units.entries()) {
    const isOurs = ours.places.has(index);
    const isTheirs = theirs.places.has(index);
    mergeAdded(
      takeAdded(ours, ours.places.get(index)),
      takeAdded(theirs, theirs.places.get(index))
    );
    const ourUnit = takeVersion(ours, index);
    const theirUnit = takeVersion(theirs, index);
    if (isOurs && isTheirs) {
      const { raw, separatorAfter } = unit;
      const [ourEnd = separatorAfter, theirEnd = separatorAfter] = [
        ourUnit?.separatorAfter,
        theirUnit?.separatorAfter,
      ];
      const changed = ourEnd === separatorAfter ? theirEnd : ourEnd;
      const isClash = ourEnd !== separatorAfter && theirEnd !== separatorAfter;
      merge({ raw, separatorAfter: isClash ? separatorAfter : changed });
    } else if (isOurs) merge(theirUnit);
    else if (isTheirs || ourUnit?.raw === theirUnit?.raw) merge(ourUnit);
    else {
      const headers = [base, local, remote].flatMap(
        ({ frontmatter }) => frontmatter ?? []
      );
      const isHeader = unit.kind === 'frontmatter' && headers.length === 3;
      const raw = isHeader
        ? mergeFrontmatter(headers[0], headers[1], headers[2])
        : null;
      if (raw !== null) {
        merge({ raw, separatorAfter: unit.separatorAfter });
        continue;
      }
      const reason = ourUnit && theirUnit ? 'both-modified' : 'modify-delete';
      conflicts.push({
        baseRaw: unit.raw,
        kind: unit.kind,
        localRaw: ourUnit?.raw ?? null,
        reason: isHeader ? 'frontmatter-key-conflict' : reason,
        remoteRaw: theirUnit?.raw ?? null,
        sectionPath: unit.sectionPath,
        unitId: unit.id,
      });
    }
  }
  mergeAdded(
    takeAdded(ours, ours.units.length),
    takeAdded(theirs, theirs.units.length)
  );

  // A deleted end leaves the blank line in front of it.
  if (merged.endsWith(blankLine)) {
    while (merged.endsWith(eol)) merged = merged.slice(0, -eol.length);
    if (base.trailingNewline) merged += eol;
  }
  const hasConflicts = conflicts.length > 0;
  return {
    autoMergedContent: hasConflicts
      ? null
      : (base.bom ? '\uFEFF' : '') + merged,
    autoMergedUnits,
    conflicts,
    hasConflicts,
  };
}
