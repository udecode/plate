'use client';

import {
  CheckCheckIcon,
  CheckIcon,
  Code2Icon,
  EyeIcon,
  FileCodeIcon,
  LockIcon,
  SquareSplitHorizontalIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { TrailingBlockPlugin } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbarKit } from '@/registry/components/editor/fixed-toolbar-buttons';
import {
  computeRfcReadiness,
  computeUnifiedDiff,
  detectSourceRedactionViolations,
  extractRfcChecklists,
  type GitSourceDocument,
  type GitSourceUnit,
  type GitUnifiedDiff,
  parseFrontmatterFields,
  parseGitSourceDocument,
  patchChecklistItem,
  patchGitSourceDocument,
  scanGitContentSecrets,
  validateRepoLinks,
} from '@/registry/components/editor/gitsync-engine';
import { EditorKit } from '@/registry/components/editor/plugins';

const EMPTY_REPO_FILES: Readonly<Record<string, string>> = {};

const FIXED_TOOLBAR_PLUGINS = new Set<unknown>(FixedToolbarKit);

const GITSYNC_UNIT_PLUGINS = EditorKit.filter(
  (plugin) =>
    !FIXED_TOOLBAR_PLUGINS.has(plugin) && plugin !== TrailingBlockPlugin
);

export type GitSyncViewMode = 'diff' | 'source' | 'visual';

export type GitSyncSubmitPrPayload = Readonly<{
  branch: string;
  content: string;
  diff: GitUnifiedDiff;
  filePath: string;
  repoName: string;
}>;

export type GitSyncWorkbenchProps = Readonly<{
  branch?: string;
  defaultBranch?: string;
  filePath?: string;
  initialSource: string;
  onSourceChange?: (nextSource: string) => void;
  onSubmitPr?: (payload: GitSyncSubmitPrPayload) => void;
  repoFiles?: Readonly<Record<string, string>>;
  repoName?: string;
}>;

export function escapeMdxCurlyBraces(markdown: string): string {
  const lines = markdown.split('\n');
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let inBlockMath = false;
  return lines
    .map((line) => {
      const fenceMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        const ch = marker[0] as '`' | '~';
        if (fenceChar === null) {
          fenceChar = ch;
          fenceLen = marker.length;
          return line;
        }
        if (
          ch === fenceChar &&
          marker.length >= fenceLen &&
          fenceMatch[2].trim() === ''
        ) {
          fenceChar = null;
          fenceLen = 0;
        }
        return line;
      }
      if (fenceChar !== null) return line;
      if (/^[ \t]*\$\$[ \t]*$/.test(line)) {
        inBlockMath = !inBlockMath;
        return line;
      }
      if (inBlockMath) return line;
      // Escape unescaped braces outside inline backtick code spans and inline math `$...$`
      let out = '';
      let i = 0;
      while (i < line.length) {
        if (line[i] === '`') {
          let ticks = 0;
          while (i + ticks < line.length && line[i + ticks] === '`') ticks += 1;
          const delim = '`'.repeat(ticks);
          const closeIdx = line.indexOf(delim, i + ticks);
          if (closeIdx !== -1) {
            out += line.slice(i, closeIdx + ticks);
            i = closeIdx + ticks;
            continue;
          }
          out += delim;
          i += ticks;
          continue;
        }
        if (line[i] === '$') {
          const isDouble = line[i + 1] === '$';
          const delim = isDouble ? '$$' : '$';
          const nextCh = line[i + delim.length] ?? '';
          // Single-$ inline math must not open with whitespace; skip currency amounts like "$5 ... $10"
          const validOpen = isDouble || (nextCh !== '' && !/\s/.test(nextCh));
          if (validOpen) {
            const closeIdx = line.indexOf(delim, i + delim.length);
            const prevCloseCh = closeIdx > 0 ? line[closeIdx - 1] : '';
            const afterCloseCh =
              closeIdx !== -1 ? (line[closeIdx + delim.length] ?? '') : '';
            const validClose =
              closeIdx !== -1 &&
              (isDouble ||
                (!/\s/.test(prevCloseCh) && !/\d/.test(afterCloseCh)));
            if (validClose) {
              out += line.slice(i, closeIdx + delim.length);
              i = closeIdx + delim.length;
              continue;
            }
          }
        }
        if (line[i] === '\\' && i + 1 < line.length) {
          out += line[i] + line[i + 1];
          i += 2;
          continue;
        }
        if (line[i] === '{' || line[i] === '}') {
          out += `\\${line[i]}`;
          i += 1;
          continue;
        }
        out += line[i];
        i += 1;
      }
      return out;
    })
    .join('\n');
}

function buildReferenceDefSuffix(parsed: GitSourceDocument): string {
  const defs = parsed.units
    .filter((u) => u.kind === 'reference-defs')
    .map((u) => u.raw)
    .join('\n\n');
  return defs.length > 0 ? `\n\n${defs}` : '';
}

type ReferenceDefEntry = Readonly<{
  label: string;
  url: string;
}>;

function extractReferenceDefMap(
  parsed: GitSourceDocument
): readonly ReferenceDefEntry[] {
  const entries: ReferenceDefEntry[] = [];
  for (const unit of parsed.units) {
    if (unit.kind !== 'reference-defs') continue;
    for (const line of unit.raw.split(/\r?\n/)) {
      const m =
        /^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/.exec(
          line
        );
      if (m) {
        entries.push({ label: m[1], url: m[2] });
      }
    }
  }
  return entries;
}

function restoreReferenceLinks(
  serialized: string,
  originalUnitRaw: string,
  refDefs: readonly ReferenceDefEntry[]
): string {
  if (refDefs.length === 0) return serialized;
  const usedByUrl = new Map<string, string>();
  for (const entry of refDefs) {
    const refPattern = new RegExp(
      `\\]\\[${entry.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`,
      'i'
    );
    if (refPattern.test(originalUnitRaw)) {
      usedByUrl.set(entry.url, entry.label);
    }
  }
  if (usedByUrl.size === 0) return serialized;
  return serialized.replace(
    /\[([^\]]+)\]\(([^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g,
    (full, text: string, dest: string) => {
      const refLabel = usedByUrl.get(dest);
      return refLabel ? `[${text}][${refLabel}]` : full;
    }
  );
}

function EditableMarkdownUnitEditor({
  currentValue,
  dialect,
  onUnitChange,
  referenceDefSuffix,
  referenceDefs,
  remarkStringifyOptions,
  unit,
}: Readonly<{
  currentValue: string;
  dialect: 'md' | 'mdx';
  onUnitChange: (unitId: string, nextRaw: string) => void;
  referenceDefSuffix: string;
  referenceDefs: readonly ReferenceDefEntry[];
  remarkStringifyOptions: Readonly<{
    bullet: '*' | '+' | '-';
    emphasis: '*' | '_';
    fence: '`' | '~';
    rule: '*' | '-' | '_';
    strong: '*' | '_';
  }>;
  unit: GitSourceUnit;
}>) {
  const baselineRef = React.useRef<string | null>(null);
  const originalRawRef = React.useRef<string>(unit.raw);
  const lastEmittedRef = React.useRef<string | null>(null);
  const hydratingRef = React.useRef(false);

  const unitStringifyOptions = React.useMemo(() => {
    const localBullet = /^ {0,3}([-*+])[ \t]+/m.exec(unit.raw)?.[1] as
      | '*'
      | '+'
      | '-'
      | undefined;
    return localBullet && localBullet !== remarkStringifyOptions.bullet
      ? { ...remarkStringifyOptions, bullet: localBullet }
      : remarkStringifyOptions;
  }, [remarkStringifyOptions, unit.raw]);

  const editor = useCreateEditor(
    {
      plugins: GITSYNC_UNIT_PLUGINS,
    },
    []
  );

  React.useEffect(() => {
    const normalizeEol = (s: string) => s.replace(/\r\n/g, '\n');
    // Skip re-parsing when this unit change originated from our own visual edit so focus, caret, and undo stay intact.
    if (
      lastEmittedRef.current !== null &&
      normalizeEol(lastEmittedRef.current) === normalizeEol(currentValue)
    ) {
      return;
    }
    const parseInput = referenceDefSuffix
      ? `${currentValue}${referenceDefSuffix}`
      : currentValue;
    const parsed = editor.api.markdown.parse(parseInput, {
      lossPolicy: 'allow',
    });
    if (parsed.ok) {
      hydratingRef.current = true;
      try {
        editor.update((tx) => {
          tx.value.replace(parsed.document);
        });
      } finally {
        hydratingRef.current = false;
      }
      const serialized = editor.api.markdown.serialize({
        lossPolicy: 'allow',
        projection: 'accepted',
        remarkStringifyOptions: unitStringifyOptions,
      });
      if (serialized.ok) {
        baselineRef.current = restoreReferenceLinks(
          serialized.data.trimEnd(),
          unit.raw,
          referenceDefs
        );
      }
    }
    originalRawRef.current = unit.raw;
    lastEmittedRef.current = currentValue;
  }, [
    currentValue,
    editor,
    referenceDefSuffix,
    referenceDefs,
    unit.raw,
    unitStringifyOptions,
  ]);

  const handleChange = React.useCallback(() => {
    if (hydratingRef.current) return;
    const serialized = editor.api.markdown.serialize({
      lossPolicy: 'allow',
      projection: 'accepted',
      remarkStringifyOptions: unitStringifyOptions,
    });
    if (!serialized.ok) return;
    const restored = restoreReferenceLinks(
      serialized.data.trimEnd(),
      originalRawRef.current,
      referenceDefs
    );
    if (baselineRef.current !== null && restored === baselineRef.current) {
      if (lastEmittedRef.current !== originalRawRef.current) {
        lastEmittedRef.current = originalRawRef.current;
        onUnitChange(unit.id, originalRawRef.current);
      }
      return;
    }
    const finalText =
      dialect === 'mdx' ? escapeMdxCurlyBraces(restored) : restored;
    if (finalText !== lastEmittedRef.current) {
      lastEmittedRef.current = finalText;
      onUnitChange(unit.id, finalText);
    }
  }, [
    dialect,
    editor,
    onUnitChange,
    referenceDefs,
    unit.id,
    unitStringifyOptions,
  ]);

  return (
    <div
      className="rounded-lg border border-transparent transition-colors focus-within:border-border/80 focus-within:bg-background"
      data-slot="gitsync-markdown-unit"
      data-unit-id={unit.id}
    >
      <EditorRoot editor={editor} onValueChange={handleChange}>
        <EditorFrame>
          <EditorContainer className="min-h-0">
            <Editor
              className="min-h-0 px-3 py-1.5 text-sm leading-relaxed"
              placeholder="Write Markdown..."
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </div>
  );
}

/**
 * Visual Git/MDX docs and living engineering RFC workbench.
 * Preserves untouched Markdown, YAML/TOML comments, reference links, and MDX islands byte-for-byte
 * while showing a live minimal unified PR diff, RFC checklist readiness, and pre-merge checks.
 */
type GitSyncEditSession = Readonly<{
  checklistEdits: Readonly<Record<string, boolean>>;
  frontmatterEdits: Readonly<Record<string, string>>;
  rawSourceOverride: string | null;
  sourceKey: string;
  submittedForSource: string | null;
  unitEdits: Readonly<Record<string, string>>;
  visualBaseSource: string;
}>;

function createEmptySession(initialSource: string): GitSyncEditSession {
  return {
    checklistEdits: {},
    frontmatterEdits: {},
    rawSourceOverride: null,
    sourceKey: initialSource,
    submittedForSource: null,
    unitEdits: {},
    visualBaseSource: initialSource,
  };
}

export function GitSyncWorkbench({
  branch = 'gitsync/rfc-042-sync',
  defaultBranch = 'main',
  filePath = 'docs/rfcs/rfc-042-sync.mdx',
  initialSource,
  onSourceChange,
  onSubmitPr,
  repoFiles = EMPTY_REPO_FILES,
  repoName = 'acme/engineering-rfcs',
}: GitSyncWorkbenchProps) {
  const baseSource = initialSource;
  // Visual edits stay anchored to visualBaseSource so pressing Enter inside a paragraph never splits or unmounts the focused editor.
  const [sessionState, setSessionState] = React.useState<GitSyncEditSession>(
    () => createEmptySession(initialSource)
  );
  const [viewMode, setViewMode] = React.useState<GitSyncViewMode>('visual');
  const [showFrontmatter, setShowFrontmatter] = React.useState(true);

  const session =
    sessionState.sourceKey === initialSource
      ? sessionState
      : createEmptySession(initialSource);
  const {
    checklistEdits,
    frontmatterEdits,
    rawSourceOverride,
    submittedForSource,
    unitEdits,
    visualBaseSource,
  } = session;

  const updateSession = React.useCallback(
    (updater: (prev: GitSyncEditSession) => GitSyncEditSession) => {
      setSessionState((prev) => {
        const current =
          prev.sourceKey === initialSource
            ? prev
            : createEmptySession(initialSource);
        return updater(current);
      });
    },
    [initialSource]
  );

  const baseParsed = React.useMemo(
    () => parseGitSourceDocument(baseSource, { filePath }),
    [baseSource, filePath]
  );

  const visualParsed = React.useMemo(
    () => parseGitSourceDocument(visualBaseSource, { filePath }),
    [filePath, visualBaseSource]
  );

  const currentSource = React.useMemo(() => {
    if (rawSourceOverride !== null) return rawSourceOverride;
    const editedEntries = Object.entries(unitEdits);
    const fmEntries = Object.entries(frontmatterEdits);
    const checklistEntries = Object.entries(checklistEdits);
    if (
      editedEntries.length === 0 &&
      fmEntries.length === 0 &&
      checklistEntries.length === 0
    ) {
      return visualBaseSource;
    }
    const operations = editedEntries.map(([unitId, content]) => ({
      content,
      op: 'replace' as const,
      unitId,
    }));
    const checklistToggles = checklistEntries.map(([id, checked]) => ({
      checked,
      id,
    }));
    const res = patchGitSourceDocument(visualParsed, {
      ...(checklistToggles.length > 0 ? { checklistToggles } : {}),
      expectedBaseSha256: visualParsed.baseSourceSha256,
      filePath,
      ...(fmEntries.length > 0
        ? { frontmatterPatch: { set: frontmatterEdits } }
        : {}),
      ...(operations.length > 0 ? { operations } : {}),
    });
    return res.ok ? res.content : visualBaseSource;
  }, [
    checklistEdits,
    filePath,
    frontmatterEdits,
    rawSourceOverride,
    unitEdits,
    visualBaseSource,
    visualParsed,
  ]);

  const prSubmitted = submittedForSource === currentSource;

  const prevEmittedSourceRef = React.useRef(initialSource);
  React.useEffect(() => {
    if (currentSource !== prevEmittedSourceRef.current) {
      prevEmittedSourceRef.current = currentSource;
      onSourceChange?.(currentSource);
    }
  }, [currentSource, onSourceChange]);

  const switchViewMode = React.useCallback(
    (nextMode: GitSyncViewMode) => {
      if (nextMode !== 'source' && rawSourceOverride !== null) {
        updateSession((prev) => ({
          ...createEmptySession(prev.sourceKey),
          submittedForSource: prev.submittedForSource,
          visualBaseSource: rawSourceOverride,
        }));
      }
      setViewMode(nextMode);
    },
    [rawSourceOverride, updateSession]
  );

  const handleShortcutToggle = React.useEffectEvent((event: KeyboardEvent) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      event.shiftKey &&
      event.key.toLowerCase() === 's'
    ) {
      event.preventDefault();
      switchViewMode(viewMode === 'source' ? 'visual' : 'source');
    }
  });

  // Cmd/Ctrl+Shift+S toggles Visual <-> Source mode (Mintlify shortcut)
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleShortcutToggle(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const parsed = React.useMemo(
    () => parseGitSourceDocument(currentSource, { filePath }),
    [currentSource, filePath]
  );

  const referenceDefSuffix = React.useMemo(
    () => buildReferenceDefSuffix(visualParsed),
    [visualParsed]
  );

  const referenceDefs = React.useMemo(
    () => extractReferenceDefMap(visualParsed),
    [visualParsed]
  );

  const { bulletChar, emphasisChar, fenceChar, ruleChar, strongChar } =
    visualParsed.conventions;

  const remarkStringifyOptions = React.useMemo(
    () => ({
      bullet: bulletChar,
      emphasis: emphasisChar,
      fence: fenceChar,
      rule: ruleChar,
      strong: strongChar,
    }),
    [bulletChar, emphasisChar, fenceChar, ruleChar, strongChar]
  );

  const visibleUnits = React.useMemo(
    () => visualParsed.units.filter((unit) => unit.kind !== 'frontmatter'),
    [visualParsed.units]
  );

  const frontmatterFields = React.useMemo(
    () =>
      parsed.frontmatter ? parseFrontmatterFields(parsed.frontmatter) : [],
    [parsed.frontmatter]
  );

  const checklistItems = React.useMemo(
    () => extractRfcChecklists(currentSource, { filePath }),
    [currentSource, filePath]
  );

  const readiness = React.useMemo(
    () => computeRfcReadiness(checklistItems),
    [checklistItems]
  );

  const diffReport = React.useMemo(() => {
    const sameCount = parsed.units.filter((u) =>
      baseParsed.units.some((b) => b.rawDigest === u.rawDigest)
    ).length;
    const opaquePreserved = parsed.units.filter(
      (u) =>
        (u.kind === 'mdx-esm' ||
          u.kind === 'mdx-jsx' ||
          u.kind === 'html-comment' ||
          u.kind === 'reference-defs') &&
        baseParsed.units.some((b) => b.rawDigest === u.rawDigest)
    ).length;
    return { opaquePreserved, sameCount };
  }, [baseParsed.units, parsed.units]);

  const liveDiff = React.useMemo(
    () => computeUnifiedDiff(baseSource, currentSource, { filePath }),
    [baseSource, currentSource, filePath]
  );

  const keyedDiffLines = React.useMemo(() => {
    if (!liveDiff.text) return [];
    const seen = new Map<string, number>();
    return liveDiff.text.split('\n').map((line) => {
      const count = seen.get(line) ?? 0;
      seen.set(line, count + 1);
      return { key: `${line}:${count}`, line };
    });
  }, [liveDiff.text]);

  const secretScan = React.useMemo(
    () => scanGitContentSecrets(currentSource, { dialect: parsed.dialect }),
    [currentSource, parsed.dialect]
  );

  const linkValidation = React.useMemo(
    () =>
      validateRepoLinks({
        content: currentSource,
        dialect: parsed.dialect,
        filePath,
        repoFiles,
      }),
    [currentSource, filePath, parsed.dialect, repoFiles]
  );

  const redactionViolations = React.useMemo(
    () =>
      detectSourceRedactionViolations(
        currentSource,
        { publicTarget: true },
        { filePath }
      ),
    [currentSource, filePath]
  );

  const preMergeClear =
    secretScan.ok && linkValidation.ok && redactionViolations.length === 0;

  const diagnosticItems = React.useMemo(() => {
    const out: Array<{ detail: string; key: string; line: number }> = [];
    for (const f of secretScan.findings) {
      out.push({
        detail: `Secret (${f.ruleId}): ${f.maskedPreview}`,
        key: `sec:${f.line}:${f.digestSha256}`,
        line: f.line,
      });
    }
    for (const v of redactionViolations) {
      out.push({
        detail: v.detail,
        key: `red:${v.line}:${v.code}:${v.detail}`,
        line: v.line,
      });
    }
    for (const issue of linkValidation.issues) {
      out.push({
        detail: `Link (${issue.code}): ${issue.destination}`,
        key: `lnk:${issue.line}:${issue.code}:${issue.destination}`,
        line: issue.line,
      });
    }
    return out.slice(0, 5);
  }, [linkValidation.issues, redactionViolations, secretScan.findings]);

  const handleFrontmatterUpdate = React.useCallback(
    (key: string, nextValue: string) => {
      if (rawSourceOverride !== null) {
        const res = patchGitSourceDocument(parsed, {
          expectedBaseSha256: parsed.baseSourceSha256,
          filePath,
          frontmatterPatch: { set: { [key]: nextValue } },
        });
        if (res.ok) {
          updateSession((prev) => ({
            ...prev,
            rawSourceOverride: res.content,
          }));
        }
        return;
      }
      updateSession((prev) => ({
        ...prev,
        frontmatterEdits: { ...prev.frontmatterEdits, [key]: nextValue },
      }));
    },
    [filePath, parsed, rawSourceOverride, updateSession]
  );

  const handleUnitChange = React.useCallback(
    (unitId: string, nextRaw: string) => {
      const baseUnit = visualParsed.units.find((u) => u.id === unitId);
      const unitChecklistIds = baseUnit
        ? new Set(
            extractRfcChecklists(baseUnit.raw, { filePath }).map((c) => c.id)
          )
        : null;
      updateSession((prev) => {
        let nextUnitEdits = prev.unitEdits;
        if (baseUnit && nextRaw === baseUnit.raw) {
          if (unitId in prev.unitEdits) {
            const copy = { ...prev.unitEdits };
            delete copy[unitId];
            nextUnitEdits = copy;
          }
        } else if (prev.unitEdits[unitId] !== nextRaw) {
          nextUnitEdits = { ...prev.unitEdits, [unitId]: nextRaw };
        }

        let nextChecklistEdits = prev.checklistEdits;
        if (unitChecklistIds && unitChecklistIds.size > 0) {
          let changed = false;
          const copy = { ...prev.checklistEdits };
          for (const id of Object.keys(copy)) {
            if (unitChecklistIds.has(id)) {
              delete copy[id];
              changed = true;
            }
          }
          if (changed) nextChecklistEdits = copy;
        }

        if (
          nextUnitEdits === prev.unitEdits &&
          nextChecklistEdits === prev.checklistEdits
        ) {
          return prev;
        }
        return {
          ...prev,
          checklistEdits: nextChecklistEdits,
          unitEdits: nextUnitEdits,
        };
      });
    },
    [filePath, updateSession, visualParsed.units]
  );

  const handleChecklistToggle = React.useCallback(
    (itemId: string, nextChecked: boolean) => {
      if (rawSourceOverride !== null) {
        const res = patchChecklistItem(
          rawSourceOverride,
          { checked: nextChecked, id: itemId },
          { filePath }
        );
        if (res.ok) {
          updateSession((prev) => ({
            ...prev,
            rawSourceOverride: res.content,
          }));
        }
        return;
      }
      const targetItem = checklistItems.find((c) => c.id === itemId);
      for (const [editedUnitId, editedRaw] of Object.entries(unitEdits)) {
        const subItems = extractRfcChecklists(editedRaw, { filePath });
        const matchedSub =
          subItems.find((s) => s.id === itemId) ??
          (targetItem
            ? subItems.find((s) => s.text === targetItem.text)
            : undefined);
        if (matchedSub) {
          const patchedUnit = patchChecklistItem(
            editedRaw,
            { checked: nextChecked, id: matchedSub.id },
            { filePath }
          );
          if (patchedUnit.ok) {
            updateSession((prev) => ({
              ...prev,
              unitEdits: {
                ...prev.unitEdits,
                [editedUnitId]: patchedUnit.content,
              },
            }));
          }
          return;
        }
      }
      updateSession((prev) => ({
        ...prev,
        checklistEdits: { ...prev.checklistEdits, [itemId]: nextChecked },
      }));
    },
    [checklistItems, filePath, rawSourceOverride, unitEdits, updateSession]
  );

  const handlePreviewPr = React.useCallback(() => {
    updateSession((prev) => ({
      ...prev,
      submittedForSource: currentSource,
    }));
    switchViewMode('diff');
    onSubmitPr?.({
      branch,
      content: currentSource,
      diff: liveDiff,
      filePath,
      repoName,
    });
  }, [
    branch,
    currentSource,
    filePath,
    liveDiff,
    onSubmitPr,
    repoName,
    switchViewMode,
    updateSession,
  ]);

  const hasChanges = currentSource !== baseSource;

  return (
    <div
      className="flex flex-col gap-4 rounded-xl border bg-background p-4 shadow-xs"
      data-slot="gitsync-workbench"
    >
      {/* Slim top toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <FileCodeIcon className="size-4 text-muted-foreground" />
            <span>{filePath}</span>
          </span>
          <Badge className="gap-1 font-normal" variant="secondary">
            <Code2Icon className="size-3" />
            <span>{branch}</span>
          </Badge>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <LockIcon className="size-3" />
            <span>PR into {defaultBranch}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-lg border bg-muted/40 p-1"
            role="tablist"
          >
            <Button
              aria-selected={viewMode === 'visual'}
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => switchViewMode('visual')}
              role="tab"
              size="sm"
              type="button"
              variant={viewMode === 'visual' ? 'secondary' : 'ghost'}
            >
              <EyeIcon className="size-3.5" />
              Visual
            </Button>
            <Button
              aria-selected={viewMode === 'diff'}
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => switchViewMode('diff')}
              role="tab"
              size="sm"
              type="button"
              variant={viewMode === 'diff' ? 'secondary' : 'ghost'}
            >
              <SquareSplitHorizontalIcon className="size-3.5" />
              Diff
              {hasChanges && (
                <span className="ml-0.5 font-mono text-xs text-emerald-600 dark:text-emerald-400">
                  +{liveDiff.addedLines}/-{liveDiff.removedLines}
                </span>
              )}
            </Button>
            <Button
              aria-selected={viewMode === 'source'}
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => switchViewMode('source')}
              role="tab"
              size="sm"
              type="button"
              variant={viewMode === 'source' ? 'secondary' : 'ghost'}
            >
              <Code2Icon className="size-3.5" />
              Source
            </Button>
          </div>

          <Button
            className="h-8 gap-1.5 text-xs"
            disabled={!hasChanges || !preMergeClear}
            onClick={handlePreviewPr}
            size="sm"
            type="button"
          >
            {prSubmitted ? 'PR Ready' : 'Preview PR'}
          </Button>
        </div>
      </div>

      {/* Main workspace: >= 68% canvas for document, slim 300px rail for checklist & checks */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-3">
          {viewMode === 'visual' && (
            <>
              {frontmatterFields.length > 0 && (
                <div
                  className="rounded-lg border bg-muted/20 p-3"
                  data-slot="gitsync-frontmatter"
                >
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-muted-foreground">
                      Frontmatter ({parsed.frontmatter?.format.toUpperCase()}) ·
                      comments preserved
                    </span>
                    <Button
                      className="h-6 px-2 text-xs"
                      onClick={() => setShowFrontmatter((v) => !v)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {showFrontmatter ? 'Hide' : 'Show'}
                    </Button>
                  </div>
                  {showFrontmatter && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {frontmatterFields.map((field) => (
                        <label
                          className="flex flex-col gap-1 text-xs"
                          key={`${field.key}:${field.startLine}`}
                        >
                          <span className="font-mono text-xs text-muted-foreground">
                            {field.key}
                          </span>
                          <Input
                            aria-label={`Frontmatter ${field.key}`}
                            className="h-8 bg-background text-xs"
                            disabled={!field.editable}
                            onChange={(e) =>
                              handleFrontmatterUpdate(field.key, e.target.value)
                            }
                            value={field.value}
                          />
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2" data-slot="gitsync-units">
                {visibleUnits.map((unit) => {
                  if (unit.editable) {
                    const effectiveValue = unitEdits[unit.id] ?? unit.raw;
                    return (
                      <EditableMarkdownUnitEditor
                        currentValue={effectiveValue}
                        dialect={visualParsed.dialect}
                        key={unit.id}
                        onUnitChange={handleUnitChange}
                        referenceDefs={referenceDefs}
                        referenceDefSuffix={referenceDefSuffix}
                        remarkStringifyOptions={remarkStringifyOptions}
                        unit={unit}
                      />
                    );
                  }

                  const label =
                    unit.kind === 'mdx-esm'
                      ? 'MDX import / export'
                      : unit.kind === 'mdx-jsx'
                        ? 'Preserved MDX component'
                        : unit.kind === 'html-comment'
                          ? 'Preserved HTML comment'
                          : unit.kind === 'reference-defs'
                            ? 'Preserved reference links'
                            : 'Source-preserved block';

                  return (
                    <div
                      className="rounded-lg border border-dashed bg-muted/25 px-3 py-2"
                      data-slot="gitsync-opaque-island"
                      data-unit-kind={unit.kind}
                      key={unit.id}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-muted-foreground">
                          {label}
                        </span>
                        <Badge className="text-xs" variant="outline">
                          Exact bytes kept
                        </Badge>
                      </div>
                      <pre className="font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
                        {unit.raw}
                      </pre>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {viewMode === 'diff' && (
            <div
              className="rounded-lg border bg-muted/15 p-3"
              data-slot="gitsync-diff-view"
            >
              <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {repoName} · {branch}
                </span>
                <span>
                  {diffReport.opaquePreserved} MDX/comment islands untouched
                </span>
              </div>
              {hasChanges ? (
                <pre className="rounded-md border bg-background p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap">
                  {keyedDiffLines.map(({ key, line }) => {
                    const cls = line.startsWith('+')
                      ? 'block bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : line.startsWith('-')
                        ? 'block bg-rose-500/10 text-rose-700 dark:text-rose-300'
                        : line.startsWith('@@')
                          ? 'block text-muted-foreground'
                          : 'block';
                    return (
                      <span className={cls} key={key}>
                        {line}
                      </span>
                    );
                  })}
                </pre>
              ) : (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  No pending changes yet. Edit any paragraph, frontmatter field,
                  or checklist item to preview a surgical Git PR diff.
                </p>
              )}
            </div>
          )}

          {viewMode === 'source' && (
            <div
              className="flex flex-col gap-2"
              data-slot="gitsync-source-view"
            >
              <textarea
                aria-label="Raw MDX source"
                className="min-h-[420px] w-full rounded-lg border bg-background p-3 font-mono text-xs leading-5 focus:ring-2 focus:ring-ring focus:outline-none"
                onChange={(e) => {
                  const val = e.target.value;
                  updateSession((prev) => ({
                    ...prev,
                    rawSourceOverride: val,
                  }));
                }}
                spellCheck={false}
                value={currentSource}
              />
            </div>
          )}
        </div>

        {/* Slim right rail: RFC Checklist + Pre-merge status */}
        <aside className="flex flex-col gap-3">
          <div
            className="rounded-lg border bg-muted/15 p-3"
            data-slot="gitsync-checklist-panel"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold">RFC Spec Checklist</span>
              <Badge variant={readiness.ready ? 'default' : 'secondary'}>
                {readiness.checked}/{readiness.total}
              </Badge>
            </div>
            <div className="flex flex-col gap-2">
              {checklistItems.map((item) => (
                <label
                  className="flex cursor-pointer items-start gap-2 rounded-md border bg-background p-2 text-xs transition-colors hover:bg-muted/40"
                  key={item.id}
                >
                  <input
                    checked={item.checked}
                    className="mt-0.5 size-3.5 rounded accent-primary"
                    onChange={(e) =>
                      handleChecklistToggle(item.id, e.target.checked)
                    }
                    type="checkbox"
                  />
                  <span className="flex flex-col gap-1">
                    <span
                      className={
                        item.checked ? 'text-muted-foreground line-through' : ''
                      }
                    >
                      {item.text.replace(/\s*@file:[^\s,)\]]+/g, '').trim()}
                    </span>
                    {item.fileRefs.length > 0 && (
                      <span className="font-mono text-xs text-muted-foreground">
                        {item.fileRefs.join(', ')}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div
            className="rounded-lg border bg-muted/15 p-3"
            data-slot="gitsync-checks-panel"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold">Pre-PR Checks</span>
              {preMergeClear ? (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                  <CheckCheckIcon className="size-3.5" />
                  Clear
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs text-destructive">
                  <TriangleAlertIcon className="size-3.5" />
                  Blocked
                </span>
              )}
            </div>

            <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
              <li className="flex items-center justify-between">
                <span>Secrets scan</span>
                <span
                  className={
                    secretScan.ok
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-destructive'
                  }
                >
                  {secretScan.ok
                    ? 'Pass'
                    : `${secretScan.findings.length} blocked`}
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span>Visibility & redaction</span>
                <span
                  className={
                    redactionViolations.length === 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-destructive'
                  }
                >
                  {redactionViolations.length === 0
                    ? 'Public safe'
                    : `${redactionViolations.length} blocked`}
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span>Relative links & anchors</span>
                <span
                  className={
                    linkValidation.ok
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-destructive'
                  }
                >
                  {linkValidation.ok
                    ? `${linkValidation.checkedLinks} valid`
                    : `${linkValidation.issues.length} broken`}
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span>Untouched units kept</span>
                <span>
                  {diffReport.sameCount}/{parsed.units.length}
                </span>
              </li>
            </ul>

            {diagnosticItems.length > 0 && (
              <ul
                className="mt-2.5 flex flex-col gap-1 border-t pt-2 text-xs text-destructive"
                data-slot="gitsync-check-diagnostics"
              >
                {diagnosticItems.map((item) => (
                  <li className="break-words" key={item.key}>
                    <span className="font-mono">L{item.line}:</span>{' '}
                    {item.detail}
                  </li>
                ))}
              </ul>
            )}

            {prSubmitted && preMergeClear && (
              <div className="mt-3 flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                <CheckIcon className="size-3.5 shrink-0" />
                <span>
                  Surgical PR ready on {branch} (+{liveDiff.addedLines}/-
                  {liveDiff.removedLines} lines).
                </span>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
