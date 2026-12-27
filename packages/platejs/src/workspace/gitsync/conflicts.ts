import { parseFrontmatterFields } from './frontmatter-parse';
import {
  YAML_BOOL_RE,
  YAML_NUMBER_RE,
  patchFrontmatterRaw,
} from './frontmatter-patch';
import { parseGitSourceDocument } from './parse';
import type {
  GitFrontmatterBlock,
  GitFrontmatterField,
  GitSourceUnit,
  GitSyncConflictReport,
  GitSyncUnitConflict,
  ParseGitSourceOptions,
} from './types';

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
  if (localSource === remoteSource) {
    const parsed = parseGitSourceDocument(localSource, options);
    return {
      autoMergedContent: localSource,
      autoMergedUnits: parsed.units.length,
      conflicts: [],
      hasConflicts: false,
    };
  }
  if (localSource === baseSource) {
    const parsed = parseGitSourceDocument(remoteSource, options);
    return {
      autoMergedContent: remoteSource,
      autoMergedUnits: parsed.units.length,
      conflicts: [],
      hasConflicts: false,
    };
  }
  if (remoteSource === baseSource) {
    const parsed = parseGitSourceDocument(localSource, options);
    return {
      autoMergedContent: localSource,
      autoMergedUnits: parsed.units.length,
      conflicts: [],
      hasConflicts: false,
    };
  }

  const base = parseGitSourceDocument(baseSource, options);
  const local = parseGitSourceDocument(localSource, options);
  const remote = parseGitSourceDocument(remoteSource, options);

  const MAX_CONFLICT_LCS_CELLS = 1_000_000;
  const lcsMap = (
    from: readonly GitSourceUnit[],
    to: readonly GitSourceUnit[]
  ): Map<number, number> => {
    const m = from.length;
    const n = to.length;
    const matched = new Map<number, number>();
    let prefix = 0;
    while (
      prefix < m &&
      prefix < n &&
      from[prefix].rawDigest === to[prefix].rawDigest
    ) {
      matched.set(prefix, prefix);
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < m - prefix &&
      suffix < n - prefix &&
      from[m - 1 - suffix].rawDigest === to[n - 1 - suffix].rawDigest
    ) {
      matched.set(m - 1 - suffix, n - 1 - suffix);
      suffix += 1;
    }
    const midM = m - prefix - suffix;
    const midN = n - prefix - suffix;
    if (midM <= 0 || midN <= 0) return matched;
    if (midM * midN > MAX_CONFLICT_LCS_CELLS) {
      // Bounded linear fallback when unit counts exceed LCS memory cap
      let cursor = prefix;
      for (let i = prefix; i < m - suffix; i += 1) {
        for (let j = cursor; j < n - suffix; j += 1) {
          if (from[i].rawDigest === to[j].rawDigest) {
            matched.set(i, j);
            cursor = j + 1;
            break;
          }
        }
      }
      return matched;
    }
    const dp = new Int32Array((midM + 1) * (midN + 1));
    const w = midN + 1;
    for (let i = midM - 1; i >= 0; i -= 1) {
      for (let j = midN - 1; j >= 0; j -= 1) {
        if (from[prefix + i].rawDigest === to[prefix + j].rawDigest) {
          dp[i * w + j] = dp[(i + 1) * w + (j + 1)] + 1;
        } else {
          dp[i * w + j] = Math.max(dp[(i + 1) * w + j], dp[i * w + (j + 1)]);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < midM && j < midN) {
      if (from[prefix + i].rawDigest === to[prefix + j].rawDigest) {
        matched.set(prefix + i, prefix + j);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * w + j] >= dp[i * w + (j + 1)]) {
        i += 1;
      } else {
        j += 1;
      }
    }
    return matched;
  };

  const baseToLocal = lcsMap(base.units, local.units);
  const baseToRemote = lcsMap(base.units, remote.units);

  const conflicts: GitSyncUnitConflict[] = [];
  const mergedChunks: string[] = [];
  if (base.leadingPrefix) {
    mergedChunks.push(base.leadingPrefix);
  }
  let autoMergedUnits = 0;

  let localCursor = 0;
  let remoteCursor = 0;

  const pushMergedUnit = (raw: string, sep: string) => {
    if (mergedChunks.length > 0) {
      const prev = mergedChunks.at(-1) ?? '';
      if (!prev.endsWith('\n\n') && !prev.endsWith('\r\n\r\n')) {
        if (prev.endsWith('\r\n') || prev.endsWith('\n')) {
          mergedChunks.push(base.eol);
        } else if (prev.length > 0) {
          mergedChunks.push(`${base.eol}${base.eol}`);
        }
      }
    }
    mergedChunks.push(raw + sep);
  };

  const parseScalarTyped = (
    f: GitFrontmatterField
  ): boolean | number | string => {
    if (f.quoteStyle !== 'none') return f.value;
    const raw = f.rawValue.trim();
    if (YAML_BOOL_RE.test(raw)) return raw.toLowerCase() === 'true';
    if (YAML_NUMBER_RE.test(raw)) {
      const num = Number(raw);
      if (Number.isFinite(num)) return num;
    }
    return f.value;
  };

  const mergeFrontmatter3Way = (
    bFm: GitFrontmatterBlock,
    lFm: GitFrontmatterBlock,
    rFm: GitFrontmatterBlock
  ): string | null => {
    const bFields = new Map(parseFrontmatterFields(bFm).map((f) => [f.key, f]));
    const lFields = new Map(parseFrontmatterFields(lFm).map((f) => [f.key, f]));
    const rFields = new Map(parseFrontmatterFields(rFm).map((f) => [f.key, f]));
    const allKeys = new Set([
      ...bFields.keys(),
      ...lFields.keys(),
      ...rFields.keys(),
    ]);

    const localSet: Record<string, boolean | number | string> = {};
    const localRemove: string[] = [];
    const remoteSet: Record<string, boolean | number | string> = {};
    const remoteRemove: string[] = [];
    const combinedSet: Record<string, boolean | number | string> = {};
    const combinedRemove: string[] = [];

    for (const key of allKeys) {
      const bf = bFields.get(key);
      const lf = lFields.get(key);
      const rf = rFields.get(key);
      const lChanged = (lf?.rawValue ?? null) !== (bf?.rawValue ?? null);
      const rChanged = (rf?.rawValue ?? null) !== (bf?.rawValue ?? null);
      if (
        lChanged &&
        rChanged &&
        (lf?.rawValue ?? null) !== (rf?.rawValue ?? null)
      ) {
        return null;
      }
      if (lChanged) {
        if (!lf) {
          localRemove.push(key);
          combinedRemove.push(key);
        } else if (!lf.editable) return null;
        else {
          const val = parseScalarTyped(lf);
          localSet[key] = val;
          combinedSet[key] = val;
        }
      }
      if (rChanged) {
        if (!rf) {
          remoteRemove.push(key);
          if (!combinedRemove.includes(key)) combinedRemove.push(key);
        } else if (!rf.editable) return null;
        else {
          const val = parseScalarTyped(rf);
          remoteSet[key] = val;
          combinedSet[key] = val;
        }
      }
    }

    // Verify neither side made unmodeled comment/whitespace/ordering edits that field-patching from base would discard
    const lCheck = patchFrontmatterRaw(bFm, {
      remove: localRemove,
      set: localSet,
    });
    const rCheck = patchFrontmatterRaw(bFm, {
      remove: remoteRemove,
      set: remoteSet,
    });
    const lHasRawOnlyEdits = !lCheck.ok || lCheck.raw !== lFm.raw;
    const rHasRawOnlyEdits = !rCheck.ok || rCheck.raw !== rFm.raw;
    if (lHasRawOnlyEdits && rHasRawOnlyEdits) {
      return null;
    }
    if (rHasRawOnlyEdits) {
      const appliedLocalOnRemote = patchFrontmatterRaw(rFm, {
        remove: localRemove,
        set: localSet,
      });
      return appliedLocalOnRemote.ok ? appliedLocalOnRemote.raw : null;
    }
    if (lHasRawOnlyEdits) {
      const appliedRemoteOnLocal = patchFrontmatterRaw(lFm, {
        remove: remoteRemove,
        set: remoteSet,
      });
      return appliedRemoteOnLocal.ok ? appliedRemoteOnLocal.raw : null;
    }

    const patched = patchFrontmatterRaw(bFm, {
      remove: combinedRemove,
      set: combinedSet,
    });
    return patched.ok ? patched.raw : null;
  };

  for (let bIdx = 0; bIdx < base.units.length; bIdx += 1) {
    const bUnit = base.units[bIdx];
    const lExact = baseToLocal.get(bIdx);
    const rExact = baseToRemote.get(bIdx);

    // Emit any pure insertions that occurred in THIS slot (between prior cursor and this anchor)
    const slotLocalStart = localCursor;
    if (lExact !== undefined) {
      while (localCursor < lExact) {
        const ins = local.units[localCursor];
        pushMergedUnit(ins.raw, ins.separatorAfter);
        autoMergedUnits += 1;
        localCursor += 1;
      }
    }
    if (rExact !== undefined) {
      while (remoteCursor < rExact) {
        const ins = remote.units[remoteCursor];
        // Dedupe only against insertions in THIS slot (slotLocalStart..lExact), never earlier doc occurrences
        const already =
          lExact !== undefined &&
          local.units
            .slice(slotLocalStart, lExact)
            .some((u) => u.rawDigest === ins.rawDigest);
        if (!already) {
          pushMergedUnit(ins.raw, ins.separatorAfter);
          autoMergedUnits += 1;
        }
        remoteCursor += 1;
      }
    }

    if (lExact !== undefined && rExact !== undefined) {
      const lSep = local.units[lExact]?.separatorAfter ?? bUnit.separatorAfter;
      const rSep = remote.units[rExact]?.separatorAfter ?? bUnit.separatorAfter;
      const mergedSep =
        lSep !== bUnit.separatorAfter && rSep === bUnit.separatorAfter
          ? lSep
          : rSep !== bUnit.separatorAfter && lSep === bUnit.separatorAfter
            ? rSep
            : bUnit.separatorAfter;
      pushMergedUnit(bUnit.raw, mergedSep);
      autoMergedUnits += 1;
      localCursor = lExact + 1;
      remoteCursor = rExact + 1;
      continue;
    }

    // Check next matched anchor to find modified span on local/remote
    const nextLocalAnchor = (() => {
      for (let k = bIdx + 1; k < base.units.length; k += 1) {
        const mapped = baseToLocal.get(k);
        if (mapped !== undefined) return mapped;
      }
      return local.units.length;
    })();
    const nextRemoteAnchor = (() => {
      for (let k = bIdx + 1; k < base.units.length; k += 1) {
        const mapped = baseToRemote.get(k);
        if (mapped !== undefined) return mapped;
      }
      return remote.units.length;
    })();

    const lCand =
      lExact === undefined && localCursor < nextLocalAnchor
        ? local.units[localCursor]
        : undefined;
    const rCand =
      rExact === undefined && remoteCursor < nextRemoteAnchor
        ? remote.units[remoteCursor]
        : undefined;

    if (lExact !== undefined && rExact === undefined) {
      // Only remote modified or deleted
      if (rCand) {
        pushMergedUnit(rCand.raw, rCand.separatorAfter);
        remoteCursor += 1;
      }
      localCursor = lExact + 1;
      autoMergedUnits += 1;
      continue;
    }

    if (rExact !== undefined && lExact === undefined) {
      // Only local modified or deleted
      if (lCand) {
        pushMergedUnit(lCand.raw, lCand.separatorAfter);
        localCursor += 1;
      }
      remoteCursor = rExact + 1;
      autoMergedUnits += 1;
      continue;
    }

    // Both sides deleted this unit identically -> clean auto-merge (no conflict)
    if (!lCand && !rCand) {
      autoMergedUnits += 1;
      continue;
    }

    // Both sides changed this unit identically
    if (lCand && rCand && lCand.raw === rCand.raw) {
      pushMergedUnit(lCand.raw, lCand.separatorAfter);
      localCursor += 1;
      remoteCursor += 1;
      autoMergedUnits += 1;
      continue;
    }

    if (
      bUnit.kind === 'frontmatter' &&
      base.frontmatter &&
      local.frontmatter &&
      remote.frontmatter
    ) {
      const mergedFm = mergeFrontmatter3Way(
        base.frontmatter,
        local.frontmatter,
        remote.frontmatter
      );
      if (mergedFm !== null) {
        pushMergedUnit(mergedFm, bUnit.separatorAfter);
        localCursor += 1;
        remoteCursor += 1;
        autoMergedUnits += 1;
        continue;
      }
      conflicts.push({
        baseRaw: bUnit.raw,
        kind: 'frontmatter',
        localRaw: lCand?.raw ?? null,
        reason: 'frontmatter-key-conflict',
        remoteRaw: rCand?.raw ?? null,
        sectionPath: bUnit.sectionPath,
        unitId: bUnit.id,
      });
      if (lCand) localCursor += 1;
      if (rCand) remoteCursor += 1;
      continue;
    }

    conflicts.push({
      baseRaw: bUnit.raw,
      kind: bUnit.kind,
      localRaw: lCand?.raw ?? null,
      reason: lCand && rCand ? 'both-modified' : 'modify-delete',
      remoteRaw: rCand?.raw ?? null,
      sectionPath: bUnit.sectionPath,
      unitId: bUnit.id,
    });
    if (lCand) localCursor += 1;
    if (rCand) remoteCursor += 1;
  }

  // Trailing insertions (deduplicating identical trailing insertions across both sides)
  const trailingLocalStart = localCursor;
  while (localCursor < local.units.length) {
    const ins = local.units[localCursor];
    pushMergedUnit(ins.raw, ins.separatorAfter);
    autoMergedUnits += 1;
    localCursor += 1;
  }
  while (remoteCursor < remote.units.length) {
    const ins = remote.units[remoteCursor];
    const already = local.units
      .slice(trailingLocalStart)
      .some((u) => u.rawDigest === ins.rawDigest);
    if (!already) {
      pushMergedUnit(ins.raw, ins.separatorAfter);
      autoMergedUnits += 1;
    }
    remoteCursor += 1;
  }

  // Trim orphaned trailing blank-line separator when tail units were deleted cleanly
  if (conflicts.length === 0 && mergedChunks.length >= 1) {
    const lastIdx = mergedChunks.length - 1;
    const lastChunk = mergedChunks[lastIdx] ?? '';
    const doubleEol = `${base.eol}${base.eol}`;
    if (lastChunk.endsWith(doubleEol)) {
      let trimmed = lastChunk;
      while (trimmed.endsWith(base.eol)) {
        trimmed = trimmed.slice(0, -base.eol.length);
      }
      mergedChunks[lastIdx] = base.trailingNewline
        ? `${trimmed}${base.eol}`
        : trimmed;
    }
  }

  const autoMergedContent =
    conflicts.length === 0
      ? (base.bom ? '\uFEFF' : '') + mergedChunks.join('')
      : null;

  return {
    autoMergedContent,
    autoMergedUnits,
    conflicts,
    hasConflicts: conflicts.length > 0,
  };
}
