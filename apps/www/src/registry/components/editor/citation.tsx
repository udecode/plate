'use client';

import { cn } from 'cn';
import {
  BookOpenCheck,
  Check,
  FileText,
  Hash,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import {
  type DecorationEntry,
  decorationFacet,
  definePlugin,
  deleteRange,
  draw,
  type EditorState,
  type ElementNode,
  ends,
  footnoteDefinitions,
  FootnotePlugin,
  footnoteSelectDefinition,
  getPluginStore,
  hasPlugin,
  insertText,
  isElementNode,
  isTextNode,
  type NodeJSON,
  pluginStoreFacet,
  point,
  provide,
  select,
  type Span,
  span,
  valueOf,
  widthOf,
} from 'platejs';
import {
  focusEditor,
  getEditableElement,
  isEditorFocused,
  scrollEditorIntoView,
  viewFacet,
} from 'platejs/dom';
import {
  type BibliographyEntry,
  type CitationDocumentLike,
  type CitationGroundingReport,
  type CitationStyleId,
  type DocumentCitationIndex,
  type GroundingCorpus,
  type GroundingFinding,
  type GroundingItemStatus,
  CITATION_STYLES,
  evaluateCitationGrounding,
  extractQuantitativeTokens,
  formatBibliography,
  formatCitationCluster,
  indexDocumentCitations,
  isValidCitationKeys,
  parseBibTeX,
} from 'platejs/labs/citations';
import { LockPlugin, isLocked } from 'platejs/lock';
import {
  EditorElement,
  EditorRoot,
  PlateView,
  footnoteFocusReference,
  nodeView,
  slotView,
  type EditorElementProps,
  type SlotProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useFootnoteLabel,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxQuery,
} from '@/registry/components/editor/inline-combobox';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  BaseCitationPlugin,
  insertCitation,
  BaseCitationTargetPlugin,
} from './citation-plugin';

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

const CITATION_TARGET_CLASS = cn(
  '[&_[data-citation-eq-number]]:relative [&_[data-citation-eq-number]]:pr-8 sm:[&_[data-citation-eq-number]]:pr-10 [&_[data-citation-eq-number]]:after:pointer-events-none [&_[data-citation-eq-number]]:after:absolute [&_[data-citation-eq-number]]:after:top-1/2 [&_[data-citation-eq-number]]:after:right-2 [&_[data-citation-eq-number]]:after:-translate-y-1/2 [&_[data-citation-eq-number]]:after:text-xs [&_[data-citation-eq-number]]:after:text-muted-foreground [&_[data-citation-eq-number]]:after:tabular-nums [&_[data-citation-eq-number]]:after:content-[attr(data-citation-eq-number)]',
  '[&_[data-citation-caption]]:before:mt-2 [&_[data-citation-caption]]:before:mb-1.5 [&_[data-citation-caption]]:before:block [&_[data-citation-caption]]:before:text-xs [&_[data-citation-caption]]:before:font-medium [&_[data-citation-caption]]:before:text-muted-foreground [&_[data-citation-caption]]:before:content-[attr(data-citation-caption)]',
  '[&_[data-citation-target^="tbl-"][data-citation-caption]]:before:ps-4 [&_[data-citation-target^="tbl-"][data-citation-caption]]:before:-mb-3'
);

export const CitationTargetPlugin = [
  BaseCitationTargetPlugin,
  provide(viewFacet, ({ host }) => {
    const classes = CITATION_TARGET_CLASS.split(/\s+/).filter(Boolean);
    host.classList.add(...classes);
    return () => host.classList.remove(...classes);
  }),
];
export const CitationPlugin = BaseCitationPlugin;

type FindingTone = 'amber' | 'emerald' | 'rose';

const TONE_STYLES: Readonly<
  Record<FindingTone, Readonly<{ badge: string; claim: string }>>
> = {
  amber: {
    badge: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    claim: 'rounded-xs bg-amber-500/15',
  },
  emerald: {
    badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    claim: 'rounded-xs bg-emerald-500/15',
  },
  rose: {
    badge: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
    claim: 'rounded-xs bg-rose-500/10',
  },
};

const STATUS_COPY: Readonly<
  Record<
    GroundingItemStatus,
    Readonly<{ label: string; message?: string; tone: FindingTone }>
  >
> = {
  'attribution-verified': { label: 'Verified', tone: 'emerald' },
  'cross-ref': { label: 'Verified', tone: 'emerald' },
  drifted: {
    label: 'Drifted',
    message: 'The pinned passage changed or moved in the source.',
    tone: 'amber',
  },
  fabricated: {
    label: 'Unlisted source',
    message: 'This source is outside the approved corpus.',
    tone: 'rose',
  },
  'numeric-mismatch': { label: 'Mismatch', tone: 'rose' },
  'quote-mismatch': {
    label: 'Quote mismatch',
    message: 'The pinned quote does not appear in the source passage.',
    tone: 'rose',
  },
  unavailable: {
    label: 'Unavailable',
    message: 'The source is unavailable.',
    tone: 'rose',
  },
  unpinned: {
    label: 'Unpinned',
    message: 'No source passage is pinned to this claim.',
    tone: 'amber',
  },
  unverified: {
    label: 'Unverified',
    message: 'The source could not be read in full.',
    tone: 'rose',
  },
  verified: { label: 'Verified', tone: 'emerald' },
};

const isFlaggedFinding = (finding: GroundingFinding) =>
  finding.status !== 'verified' && finding.status !== 'unpinned';

const getFindingKey = (finding: GroundingFinding) =>
  `${finding.root}:${finding.path.join('.')}:${finding.targetRef}#${finding.blockId ?? ''}`;

const findFigure = (text: string, figure: string) => {
  const pattern = figure
    .replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
    .replaceAll(' ', String.raw`\s+`);
  const match = new RegExp(String.raw`(?<![\d.,])${pattern}(?!\d|[.,]\d)`).exec(
    text
  );

  return match && { end: match.index + match[0].length, start: match.index };
};

type GroundingCorrection = Readonly<{ from: string; to: string }>;

/**
 * Pairs each mismatched draft figure with the one source figure of the same
 * unit that the draft never states. Returns `null` when a pairing is ambiguous,
 * so a fix never guesses.
 */
function resolveCorrections(
  finding: GroundingFinding
): readonly GroundingCorrection[] | null {
  const mismatched = finding.mismatchedTokens ?? [];
  const draft = extractQuantitativeTokens(finding.claimText ?? '');
  const unstated = extractQuantitativeTokens(finding.pinnedQuote ?? '').filter(
    (token) =>
      !draft.some(
        (stated) =>
          stated.unitKind === token.unitKind &&
          stated.currency === token.currency &&
          stated.scaled === token.scaled
      )
  );
  const corrections = mismatched.flatMap((from) => {
    const stated = draft.find((token) => token.raw === from);
    const matches = unstated.filter(
      (token) =>
        token.unitKind === stated?.unitKind &&
        token.currency === stated.currency
    );

    return matches.length === 1 ? [{ from, to: matches[0].raw }] : [];
  });
  const sources = new Set(corrections.map(({ to }) => to));

  return mismatched.length > 0 && sources.size === mismatched.length
    ? corrections
    : null;
}

function resolveElementAtPath(
  state: EditorState,
  path: readonly number[],
  root?: string
): Readonly<{ node: ElementNode; start: number }> | null {
  const doc = valueOf(state);
  let children: readonly NodeJSON[] =
    root && root !== 'main' ? (doc.roots?.[root] ?? []) : doc.children;
  let pos = 0;
  let current: ElementNode | null = null;
  for (const idx of path) {
    if (idx < 0 || idx >= children.length) return null;
    for (let i = 0; i < idx; i += 1) {
      pos += widthOf(state, children[i]);
    }
    const next = children[idx];
    if (!isElementNode(next)) return null;
    current = next;
    pos += 1;
    ({ children } = next);
  }
  return current ? { node: current, start: pos } : null;
}

/**
 * Reads the text the grounding engine compares for one pin: the whole block
 * inside a table cell, otherwise the run between the previous pin and this one.
 */
function readClaim(
  state: EditorState,
  block: ElementNode,
  blockStart: number,
  finding: GroundingFinding
) {
  const root = finding.root === 'main' ? undefined : finding.root;
  const pinIndex = finding.path.at(-1) ?? 0;
  const pins = block.children.flatMap((child, index) =>
    isElementNode(child) && child.type === 'reference' ? [index] : []
  );
  let prevPin = -1;
  for (const index of pins) {
    if (index < pinIndex) prevPin = index;
  }
  const first = finding.inDiligenceTable ? 0 : prevPin + 1;
  const last =
    finding.inDiligenceTable || !pins.some((index) => index > pinIndex)
      ? block.children.length
      : pinIndex;
  const leaves: Array<{ end: number; pos: number; start: number }> = [];
  let text = '';
  let childPos = blockStart;

  for (let index = 0; index < block.children.length; index += 1) {
    const child = block.children[index];
    const width = widthOf(state, child);
    if (index >= first && index < last) {
      const start = text.length;
      text += isTextNode(child) ? child.text : ' ';
      if (isTextNode(child)) {
        leaves.push({ end: text.length, pos: childPos, start });
      }
    }
    childPos += width;
  }

  return {
    text,
    /** Splits a span of `text` into one document range per text leaf. */
    toRanges: (targetSpan: { end: number; start: number }): Span[] =>
      leaves.flatMap((leaf) => {
        const start = Math.max(targetSpan.start, leaf.start) - leaf.start;
        const end = Math.min(targetSpan.end, leaf.end) - leaf.start;

        return start < end
          ? [span(leaf.pos + start, leaf.pos + end, root)]
          : [];
      }),
  };
}

type GroundingMark = Readonly<{
  finding: GroundingFinding;
  /** Paints the whole claim, not only its mismatched figures. */
  highlighted: boolean;
}>;

const EMPTY_MARKS: readonly GroundingMark[] = [];
const EMPTY_DECORATIONS: readonly Decoration[] = [];

const isSameMark = (a: GroundingMark, b: GroundingMark | undefined) =>
  b !== undefined &&
  a.highlighted === b.highlighted &&
  a.finding.status === b.finding.status &&
  getFindingKey(a.finding) === getFindingKey(b.finding) &&
  a.finding.mismatchedTokens?.join(',') ===
    b.finding.mismatchedTokens?.join(',');

function paintGroundingMark(
  state: EditorState,
  { finding, highlighted }: GroundingMark,
  block: ElementNode,
  blockStart: number
): Decoration[] {
  const key = getFindingKey(finding);
  const claim = readClaim(state, block, blockStart, finding);
  const claimStart = claim.text.search(/\S/);
  const claimRanges =
    highlighted && claimStart !== -1
      ? claim.toRanges({ end: claim.text.trimEnd().length, start: claimStart })
      : [];
  const figureRanges = (finding.mismatchedTokens ?? []).flatMap((figure) => {
    const match = findFigure(claim.text, figure);

    return match ? claim.toRanges(match) : [];
  });

  return [
    ...claimRanges.map((range): Decoration => ({
      kind: 'mark',
      range,
      spec: draw({
        attrs: { 'data-grounding-claim': key },
        className: TONE_STYLES[STATUS_COPY[finding.status].tone].claim,
        tag: 'span',
      }),
    })),
    ...figureRanges.map((range): Decoration => ({
      kind: 'mark',
      range,
      spec: draw({
        attrs: { 'data-grounding-figure': key },
        className:
          'cursor-pointer rounded-xs bg-rose-500/15 font-medium text-rose-700 underline decoration-rose-500 decoration-2 underline-offset-4 dark:text-rose-300',
        tag: 'span',
      }),
    })),
  ];
}

type GroundingStoreState = {
  marks: readonly GroundingMark[];
  onInspect: ((key: string) => void) | null;
};

/**
 * Paints `CitationWorkspaceProvider` grounding findings on the claims they
 * judge. Marks are view state and never enter the document or undo history.
 */
const BaseCitationGroundingPlugin = definePlugin({
  key: 'citationGrounding',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'citationGrounding',
        initialState: (): GroundingStoreState => ({
          marks: EMPTY_MARKS,
          onInspect: null,
        }),
      }),
      provide(viewFacet, ({ editor, host }) => {
        const onClick = (event: MouseEvent) => {
          const figure =
            event.target instanceof Element
              ? event.target.closest<HTMLElement>('[data-grounding-figure]')
              : null;
          const key = figure?.dataset.groundingFigure;

          if (key) {
            getPluginStore(editor, CitationGroundingPlugin).get('onInspect')?.(
              key
            );
          }
        };
        host.addEventListener('click', onClick);
        return () => host.removeEventListener('click', onClick);
      }),
      provide(decorationFacet, {
        decorate: ({ editor: view, state }): readonly Decoration[] => {
          const marks = getPluginStore(view, CitationGroundingPlugin).get(
            'marks'
          );
          if (marks.length === 0) return EMPTY_DECORATIONS;

          const out: Decoration[] = [];
          for (const mark of marks) {
            const blockPath = mark.finding.path.slice(0, -1);
            const resolved = resolveElementAtPath(
              state,
              blockPath,
              mark.finding.root
            );
            if (!resolved) continue;
            out.push(
              ...paintGroundingMark(state, mark, resolved.node, resolved.start)
            );
          }
          return out;
        },
        observe: ({ editor: view, refresh }) =>
          getPluginStore(view, CitationGroundingPlugin).subscribe(
            (state, previous) => {
              if (state.marks !== previous.marks) refresh();
            }
          ),
        pluginKey: 'citationGrounding',
      }),
    ];
  },
});

export const CitationGroundingPlugin =
  BaseCitationGroundingPlugin as typeof BaseCitationGroundingPlugin & {
    readonly __store?: GroundingStoreState;
  };

export type GroundingFindingLabel = Readonly<{
  subtitle?: string;
  title: string;
}>;

type ClaimAnchor = Readonly<{
  contextElement: Element;
  getBoundingClientRect: () => DOMRect;
}>;

/** Resolves the mark on every read, because repainting replaces its element. */
const createClaimAnchor = (editable: Element, key: string): ClaimAnchor => ({
  contextElement: editable,
  getBoundingClientRect: () => {
    const id = CSS.escape(key);
    const claim =
      editable.querySelector(`[data-grounding-claim="${id}"]`) ??
      editable.querySelector(`[data-grounding-figure="${id}"]`);
    const container =
      claim?.closest('td, [data-editor-node="element"]') ?? claim;

    return (container ?? editable).getBoundingClientRect();
  },
});

export type CitationWorkspaceContextValue = Readonly<{
  bibliography: readonly BibliographyEntry[];
  corpus?: GroundingCorpus;
  describeFinding: (finding: GroundingFinding) => GroundingFindingLabel;
  dismissInspection: () => void;
  /** Writes the source figures over the mismatched ones in the claim. */
  fixFinding: (finding: GroundingFinding) => void;
  grounding: CitationGroundingReport | null;
  index: DocumentCitationIndex;
  /** Scrolls to a claim, highlights it, and opens its source passage. */
  inspectFinding: (finding: GroundingFinding) => void;
  inspectedKey: string | null;
  panelRef: React.RefObject<HTMLElement | null>;
  /** The finding fixed a moment ago, while its confirmation shows. */
  resolvedKey: string | null;
  setBibliography: (entries: readonly BibliographyEntry[]) => void;
  setStyle: (style: CitationStyleId) => void;
  style: CitationStyleId;
}>;

const EMPTY_BIBLIOGRAPHY: readonly BibliographyEntry[] = [];
const EMPTY_KEYS: readonly string[] = [];
const EMPTY_INDEX = indexDocumentCitations(
  { children: [] },
  EMPTY_BIBLIOGRAPHY
);

const RESOLVED_CONFIRMATION_MS = 2400;

const CitationWorkspaceContext =
  React.createContext<CitationWorkspaceContextValue>({
    bibliography: [],
    describeFinding: (finding) => ({ title: finding.targetRef }),
    dismissInspection: () => {},
    fixFinding: () => {},
    grounding: null,
    index: EMPTY_INDEX,
    inspectFinding: () => {},
    inspectedKey: null,
    panelRef: { current: null },
    resolvedKey: null,
    setBibliography: () => {},
    setStyle: () => {},
    style: 'apa',
  });

export function useCitationWorkspace() {
  return React.useContext(CitationWorkspaceContext);
}

/**
 * Provides reactive bibliography state, active CSL style, derived cross-ref
 * index, and optional deterministic corpus grounding over the live editor.
 */
export function CitationWorkspaceProvider({
  bibliography: controlledBibliography,
  children,
  corpus,
  defaultBibliography = EMPTY_BIBLIOGRAPHY,
  defaultStyle = 'apa',
  describeFinding: describeFindingProp,
  onBibliographyChange,
  onSelectSource,
  onStyleChange,
  style: controlledStyle,
}: {
  bibliography?: readonly BibliographyEntry[];
  children: React.ReactNode;
  corpus?: GroundingCorpus;
  defaultBibliography?: readonly BibliographyEntry[];
  defaultStyle?: CitationStyleId;
  /** Names a finding for readers. Defaults to its source document title. */
  describeFinding?: (finding: GroundingFinding) => GroundingFindingLabel;
  onBibliographyChange?: (entries: readonly BibliographyEntry[]) => void;
  onSelectSource?: (finding: GroundingFinding) => void;
  onStyleChange?: (style: CitationStyleId) => void;
  style?: CitationStyleId;
}) {
  const editor = useEditor();
  const panelRef = React.useRef<HTMLElement | null>(null);
  const [inspection, setInspection] = React.useState<{
    /** `null` while the panel beside the document shows the finding. */
    anchor: ClaimAnchor | null;
    key: string;
  } | null>(null);
  const [resolvedKey, setResolvedKey] = React.useState<string | null>(null);
  const [internalBib, setInternalBib] =
    React.useState<readonly BibliographyEntry[]>(defaultBibliography);
  const [internalStyle, setInternalStyle] =
    React.useState<CitationStyleId>(defaultStyle);

  const bibliography = controlledBibliography ?? internalBib;
  const style = controlledStyle ?? internalStyle;

  const setBibliography = React.useCallback(
    (entries: readonly BibliographyEntry[]) => {
      if (controlledBibliography === undefined) {
        setInternalBib(entries);
      }
      onBibliographyChange?.(entries);
    },
    [controlledBibliography, onBibliographyChange]
  );

  const setStyle = React.useCallback(
    (next: CitationStyleId) => {
      if (controlledStyle === undefined) {
        setInternalStyle(next);
      }
      onStyleChange?.(next);
    },
    [controlledStyle, onStyleChange]
  );

  const doc = useEditorSelector((cur) => valueOf(cur) as CitationDocumentLike, {
    dependsOn: 'document',
  });

  const index = React.useMemo(
    () => indexDocumentCitations(doc, bibliography),
    [doc, bibliography]
  );

  const grounding = React.useMemo(() => {
    if (!corpus) return null;
    return evaluateCitationGrounding(doc, {
      ...corpus,
      bibliography,
    });
  }, [bibliography, corpus, doc]);

  const describeFinding = React.useCallback(
    (finding: GroundingFinding) =>
      describeFindingProp?.(finding) ?? {
        title:
          corpus?.documents.get(finding.targetRef)?.title ?? finding.targetRef,
      },
    [corpus, describeFindingProp]
  );

  const dismissInspection = React.useCallback(() => setInspection(null), []);

  const revealClaim = React.useCallback(
    (finding: GroundingFinding, _bottom: number) => {
      if (finding.path.length === 0) return;
      const resolved = resolveElementAtPath(
        editor.state,
        finding.path.slice(0, -1),
        finding.root
      );
      if (resolved) {
        void scrollEditorIntoView(
          editor,
          point(
            resolved.start,
            finding.root === 'main' ? undefined : finding.root
          )
        );
      }
    },
    [editor]
  );

  const inspectFinding = React.useCallback(
    (finding: GroundingFinding) => {
      const key = getFindingKey(finding);
      const editable = getEditableElement(editor);
      const canvas = editable?.getBoundingClientRect();
      const panel = panelRef.current?.getBoundingClientRect();
      const panelBeside =
        canvas &&
        panel &&
        panel.width > 0 &&
        panel.height > 0 &&
        (panel.left >= canvas.right || panel.right <= canvas.left);

      setInspection({
        anchor:
          editable && !panelBeside ? createClaimAnchor(editable, key) : null,
        key,
      });
      // The popover opens below its claim, so keep that space in view.
      revealClaim(finding, panelBeside ? 96 : 320);
      onSelectSource?.(finding);
    },
    [editor, onSelectSource, revealClaim]
  );

  const fixFinding = React.useCallback(
    (finding: GroundingFinding) => {
      const corrections = resolveCorrections(finding);
      const resolved =
        finding.path.length > 0
          ? resolveElementAtPath(
              editor.state,
              finding.path.slice(0, -1),
              finding.root
            )
          : null;

      if (!corrections || !resolved) return;

      const claim = readClaim(
        editor.state,
        resolved.node,
        resolved.start,
        finding
      );
      // Right to left, so no replacement shifts a range still to be written.
      const edits = corrections
        .flatMap(({ from, to }) => {
          const match = findFigure(claim.text, from);

          return match ? [{ ...match, to }] : [];
        })
        .sort((a, b) => b.start - a.start);

      editor.update((tx) => {
        for (const edit of edits) {
          const ranges = claim.toRanges(edit);
          if (ranges.length === 0) continue;
          const targetSpan = span(
            ranges[0].anchor.pos,
            (ranges.at(-1) ?? ranges[0]).focus.pos,
            ends(ranges[0]).root
          );
          deleteRange(tx, targetSpan);
          insertText(
            tx,
            edit.to,
            span(
              targetSpan.anchor.pos,
              targetSpan.anchor.pos,
              ends(targetSpan).root
            )
          );
        }
      });
      setInspection(null);
      setResolvedKey(getFindingKey(finding));
      revealClaim(finding, 96);
    },
    [editor, revealClaim]
  );

  React.useEffect(() => {
    if (resolvedKey === null) return undefined;

    const timer = setTimeout(
      () => setResolvedKey(null),
      RESOLVED_CONFIRMATION_MS
    );

    return () => clearTimeout(timer);
  }, [resolvedKey]);

  const inspectedKey = inspection?.key ?? null;

  React.useLayoutEffect(() => {
    if (!hasPlugin(editor, CitationGroundingPlugin)) return;

    const findings = (grounding?.findings ?? []).filter(
      (finding) => finding.kind === 'reference' && finding.path.length > 0
    );
    const marks = findings.flatMap((finding) => {
      const key = getFindingKey(finding);
      const highlighted = key === inspectedKey || key === resolvedKey;

      return highlighted || isFlaggedFinding(finding)
        ? [{ finding, highlighted }]
        : [];
    });
    const painted = getPluginStore(editor, CitationGroundingPlugin).get(
      'marks'
    );

    getPluginStore(editor, CitationGroundingPlugin).set({
      marks:
        marks.length === painted.length &&
        marks.every((mark, position) => isSameMark(mark, painted[position]))
          ? painted
          : marks,
      onInspect: (key: string) => {
        const finding = findings.find((item) => getFindingKey(item) === key);

        if (finding) inspectFinding(finding);
      },
    });
  }, [editor, grounding, inspectFinding, inspectedKey, resolvedKey]);

  const value = React.useMemo<CitationWorkspaceContextValue>(
    () => ({
      bibliography,
      corpus,
      describeFinding,
      dismissInspection,
      fixFinding,
      grounding,
      index,
      inspectFinding,
      inspectedKey,
      panelRef,
      resolvedKey,
      setBibliography,
      setStyle,
      style,
    }),
    [
      bibliography,
      corpus,
      describeFinding,
      dismissInspection,
      fixFinding,
      grounding,
      index,
      inspectFinding,
      inspectedKey,
      resolvedKey,
      setBibliography,
      setStyle,
      style,
    ]
  );

  return (
    <CitationWorkspaceContext.Provider value={value}>
      {children}
      <GroundingClaimPopover anchor={inspection?.anchor ?? null} />
    </CitationWorkspaceContext.Provider>
  );
}

function GroundingFindingBody({
  children,
  expanded,
  finding,
}: {
  children?: React.ReactNode;
  expanded: boolean;
  finding: GroundingFinding;
}) {
  const { describeFinding, fixFinding } = useCitationWorkspace();
  const readOnly = useEditorReadOnly();
  const { subtitle, title } = describeFinding(finding);
  const { label, message, tone } = STATUS_COPY[finding.status];
  const corrections = resolveCorrections(finding);
  const draftFigures = finding.mismatchedTokens?.join(', ');
  const quote = expanded ? finding.pinnedQuote : undefined;
  const quoted =
    quote && corrections?.length === 1
      ? findFigure(quote, corrections[0].to)
      : null;

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-sm font-medium text-foreground">
          {title}
        </p>
        <span
          className={cn(
            'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
            TONE_STYLES[tone].badge
          )}
        >
          {label}
        </span>
      </div>
      {subtitle && (
        <p className="mt-0.5 truncate text-muted-foreground">{subtitle}</p>
      )}
      {draftFigures ? (
        <p className="mt-2 text-sm text-foreground">
          Draft says{' '}
          <span className="font-semibold text-rose-700 dark:text-rose-300">
            {draftFigures}
          </span>
          .{' '}
          {corrections ? (
            <>
              Source says{' '}
              <span className="font-semibold">
                {corrections.map(({ to }) => to).join(', ')}
              </span>
              .
            </>
          ) : (
            'The source gives no matching figure.'
          )}
        </p>
      ) : (
        message && <p className="mt-1.5 text-muted-foreground">{message}</p>
      )}
      {quote && (
        <blockquote
          className="mt-2 rounded-md bg-muted px-2.5 py-2 leading-relaxed text-foreground"
          data-slot="source-span"
        >
          “
          {quoted ? (
            <>
              {quote.slice(0, quoted.start)}
              <mark className="rounded-xs bg-emerald-500/20 px-0.5 font-medium text-inherit">
                {quote.slice(quoted.start, quoted.end)}
              </mark>
              {quote.slice(quoted.end)}
            </>
          ) : (
            quote
          )}
          ”
        </blockquote>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2 empty:hidden">
        {corrections && !readOnly && (
          <Button
            className="h-7 px-2.5 text-xs max-lg:h-9 max-lg:px-3"
            onClick={() => fixFinding(finding)}
            size="sm"
            type="button"
          >
            {corrections.length === 1
              ? `Replace with ${corrections[0].to}`
              : 'Align to source'}
          </Button>
        )}
        {children}
      </div>
    </>
  );
}

/** Shows the inspected finding at its claim when no panel sits beside it. */
function GroundingClaimPopover({ anchor }: { anchor: ClaimAnchor | null }) {
  const editor = useEditor();
  const { dismissInspection, grounding, inspectedKey } = useCitationWorkspace();
  const finding =
    anchor &&
    grounding?.findings.find((item) => getFindingKey(item) === inspectedKey);

  if (!finding) return null;

  return (
    <FloatingPopover
      isInside={(target) => target.closest('[data-grounding-figure]') !== null}
      onOpenChange={(open) => {
        if (!open) dismissInspection();
      }}
      open
    >
      <FloatingPopoverAnchor element={anchor} />
      <FloatingPopoverContent
        aria-label="Source check"
        className="w-80 max-w-[calc(100vw-2rem)] p-3 text-xs"
        collisionBehavior="dock"
        data-slot="grounding-claim-popover"
        onInitialFocus={(event) => {
          // A click on the claim keeps its caret, so the figure stays editable.
          if (isEditorFocused(editor)) event.preventDefault();
        }}
        role="dialog"
        sideOffset={8}
      >
        <GroundingFindingBody expanded finding={finding} />
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

const HOVER_OPEN_DELAY = 150;
const HOVER_CLOSE_DELAY = 200;

export function CitationElement(props: EditorElementProps) {
  const { element } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { index, style } = useCitationWorkspace();

  const [open, setOpen] = React.useState(false);
  const [anchorEl, setAnchorEl] = React.useState<HTMLSpanElement | null>(null);
  const openTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  React.useEffect(
    () => () => {
      if (openTimerRef.current) clearTimeout(openTimerRef.current);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    },
    []
  );

  const keys = React.useMemo(
    () => (isValidCitationKeys(element.keys) ? element.keys : EMPTY_KEYS),
    [element.keys]
  );
  const form = element.form === 'narrative' ? 'narrative' : 'parenthetical';
  const formatted = React.useMemo(
    () =>
      formatCitationCluster(
        {
          form,
          keys,
          locator:
            typeof element.locator === 'string' ? element.locator : undefined,
          prefix:
            typeof element.prefix === 'string' ? element.prefix : undefined,
          suffix:
            typeof element.suffix === 'string' ? element.suffix : undefined,
        },
        index,
        { style }
      ),
    [element.locator, element.prefix, element.suffix, form, index, keys, style]
  );

  const scheduleOpen = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open) return;
    openTimerRef.current = setTimeout(() => {
      setOpen(true);
    }, HOVER_OPEN_DELAY);
  };

  const scheduleClose = () => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    closeTimerRef.current = setTimeout(() => {
      setOpen(false);
    }, HOVER_CLOSE_DELAY);
  };

  const jumpToKey = (key: string) => {
    const target = index.targets.get(key);
    const scopeRoot =
      anchorEl?.closest('[data-slot="tufte-sidenote-layout"]') ??
      anchorEl?.closest('[role="textbox"]')?.parentElement ??
      document;
    if (target) {
      const el = scopeRoot.querySelector(
        `[data-citation-target="${CSS.escape(target.label)}"]`
      );
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setOpen(false);
        return;
      }
      if (!readOnly) {
        const resolved = resolveElementAtPath(editor.state, target.path);
        if (resolved) {
          const startPoint = point(resolved.start);
          editor.update((tx) => {
            select(tx, startPoint);
          });
        }
      }
      setOpen(false);
      return;
    }
    const bibEl = document.getElementById(`bib-${key}`);
    if (bibEl) {
      bibEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setOpen(false);
    }
  };

  const isWarning = formatted.hasUnresolved || formatted.hasCollision;
  const allowWrap = style === 'bluebook' || formatted.text.length > 44;

  return (
    <EditorElement
      {...props}
      as="span"
      className="group/selected inline"
      data-slot="citation"
    >
      {props.children}
      <span
        className={cn(
          'cursor-pointer rounded border px-1 py-px text-[0.875em] font-medium transition-colors select-none group-data-[editor-selected=true]/selected:ring-2 group-data-[editor-selected=true]/selected:ring-ring',
          allowWrap
            ? 'box-decoration-slice'
            : 'inline-block max-w-full align-baseline whitespace-nowrap',
          isWarning
            ? 'border-dashed border-amber-500/80 bg-amber-500/10 text-amber-800 hover:bg-amber-500/20 dark:text-amber-300'
            : 'border-border/60 bg-secondary text-secondary-foreground hover:bg-accent hover:text-accent-foreground'
        )}
        contentEditable={false}
        data-citation-keys={keys.join(',')}
        data-slot="citation-chip"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        onMouseEnter={scheduleOpen}
        onMouseLeave={scheduleClose}
        ref={setAnchorEl}
        role="button"
        tabIndex={0}
      >
        {isWarning && (
          <TriangleAlert className="me-1 inline-block size-3 align-[-0.1em]" />
        )}
        {formatted.parts
          ? formatted.parts.map((part, partIndex) =>
              part.italic ? (
                <em key={partIndex}>{part.text}</em>
              ) : (
                <React.Fragment key={partIndex}>{part.text}</React.Fragment>
              )
            )
          : formatted.text}
      </span>
      <FloatingPopover
        insideElement={anchorEl}
        onOpenChange={setOpen}
        open={open}
      >
        <FloatingPopoverAnchor element={anchorEl} />
        <FloatingPopoverContent
          className="w-80 space-y-2.5 p-3 text-xs"
          onMouseEnter={scheduleOpen}
          onMouseLeave={scheduleClose}
        >
          {formatted.items.map((item) => {
            const target = index.targets.get(item.key);
            const bib = index.bibliography.get(item.key);
            return (
              <div
                className="space-y-1 border-b border-border/60 pb-2 last:border-none last:pb-0"
                key={item.key}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    {item.kind === 'cross-ref' && target
                      ? target.displayLabel
                      : item.kind === 'bibliography' && bib
                        ? bib.title
                        : `@${item.key}`}
                  </span>
                  {(target || bib) && (
                    <Button
                      className="h-6 px-2 text-xs"
                      onClick={() => jumpToKey(item.key)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      Jump
                    </Button>
                  )}
                </div>
                {item.kind === 'cross-ref' && target && (
                  <p className="text-muted-foreground">
                    {target.caption || `Labeled block (${target.label})`}
                  </p>
                )}
                {item.kind === 'bibliography' && bib && (
                  <p className="text-muted-foreground">
                    {(() => {
                      const names = bib.authors
                        .map((a) => a.family ?? a.literal ?? a.given)
                        .filter((n): n is string => Boolean(n));
                      if (names.length === 2) {
                        return `${names[0]} & ${names[1]}`;
                      }
                      if (names.length > 2) {
                        return `${names[0]} et al.`;
                      }
                      return names[0] ?? '';
                    })()}
                    {bib.year ? ` (${bib.year})` : ''}
                    {bib.containerTitle ? ` · ${bib.containerTitle}` : ''}
                    {bib.court ? ` · ${bib.court}` : ''}
                  </p>
                )}
                {item.kind === 'unresolved' && (
                  <p className="text-amber-700 dark:text-amber-300">
                    Unresolved key. Label a figure, table, equation, or heading
                    with <code>{item.key}</code> or add a matching BibTeX entry.
                  </p>
                )}
                {item.kind === 'collision' && (
                  <p className="text-amber-700 dark:text-amber-300">
                    Ambiguous key matches both a document cross-reference label
                    and a bibliography entry.
                  </p>
                )}
              </div>
            );
          })}
        </FloatingPopoverContent>
      </FloatingPopover>
    </EditorElement>
  );
}

/**
 * Unified `[@` combobox inserting cross-references (`fig-`, `tbl-`, `eq-`,
 * `sec-`) and BibTeX bibliography citations without colliding with
 * `MentionCombobox`'s `@` trigger.
 */
export function CitationCombobox({
  mounted,
  trigger = '[@',
}: SlotProps & { trigger?: string }) {
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );
  return (
    <InlineCombobox
      editableRef={editableRef}
      maxQueryLength={120}
      trigger={trigger}
      triggerPreviousCharPattern={null}
    >
      <CitationComboboxContent />
    </InlineCombobox>
  );
}

type CitationComboboxOption = Readonly<{
  key: string;
  keywords: readonly string[];
  label: string;
  subtitle: string;
}>;

function CitationComboboxContent() {
  const query = useInlineComboboxQuery();
  const { index } = useCitationWorkspace();

  const targetOptions = React.useMemo(
    () =>
      rankOptions<CitationComboboxOption>(
        index.targetsList.map((t) => ({
          key: t.label,
          keywords: [t.label, t.displayLabel, t.caption],
          label: `${t.displayLabel} (@${t.label})`,
          subtitle: t.caption || t.label,
        })),
        query
      ),
    [index.targetsList, query]
  );

  const bibOptions = React.useMemo(() => {
    const entries = Array.from(index.bibliography.values());
    return rankOptions<CitationComboboxOption>(
      entries.map((e) => ({
        key: e.id,
        keywords: [
          e.id,
          e.title,
          ...e.authors.map((a) => a.family ?? a.literal ?? ''),
          e.year ?? '',
        ],
        label: e.title,
        subtitle: `${e.authors
          .map((a) => a.family ?? a.literal ?? '')
          .filter(Boolean)
          .slice(0, 2)
          .join(', ')}${e.year ? ` (${e.year})` : ''}`,
      })),
      query
    );
  }, [index.bibliography, query]);

  return (
    <InlineComboboxContent>
      <InlineComboboxEmpty>
        No matching targets or citations
      </InlineComboboxEmpty>
      {targetOptions.length > 0 && (
        <InlineComboboxGroup>
          <InlineComboboxGroupLabel>Cross-references</InlineComboboxGroupLabel>
          {targetOptions.map((item) => (
            <InlineComboboxItem
              key={item.key}
              onSelect={(tx) => {
                insertCitation(
                  tx,
                  { keys: [item.key] },
                  { trailingSpace: true }
                );
              }}
            >
              <Hash className="mr-2 size-3.5 text-muted-foreground" />
              <div className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{item.label}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {item.subtitle}
                </span>
              </div>
            </InlineComboboxItem>
          ))}
        </InlineComboboxGroup>
      )}
      {bibOptions.length > 0 && (
        <InlineComboboxGroup>
          <InlineComboboxGroupLabel>Bibliography</InlineComboboxGroupLabel>
          {bibOptions.map((item) => (
            <InlineComboboxItem
              key={item.key}
              onSelect={(tx) => {
                insertCitation(
                  tx,
                  { keys: [item.key] },
                  { trailingSpace: true }
                );
              }}
            >
              <BookOpenCheck className="mr-2 size-3.5 text-muted-foreground" />
              <div className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{item.label}</span>
                <span className="truncate text-xs text-muted-foreground">
                  @{item.key} · {item.subtitle}
                </span>
              </div>
            </InlineComboboxItem>
          ))}
        </InlineComboboxGroup>
      )}
    </InlineComboboxContent>
  );
}

function SidenoteLensFocus({ refId }: { refId: string }) {
  const lensEditor = useEditor();

  React.useLayoutEffect(() => {
    lensEditor.update((tx) => {
      footnoteSelectDefinition(tx, { ref: refId });
    });
    focusEditor(lensEditor);
  }, [lensEditor, refId]);

  return null;
}

function SidenoteInlineEditor({
  onExit,
  readOnly,
  refId,
}: {
  onExit: () => void;
  readOnly: boolean;
  refId: string;
}) {
  const modelEditor = useEditor();
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const el = containerRef.current;

    if (!el) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing
      ) {
        return;
      }
      // native-override: Escape exits margin sidenote editing back to the cited prose
      event.preventDefault();
      event.stopPropagation();
      onExit();
    };

    el.addEventListener('keydown', handleKeyDown);
    return () => {
      el.removeEventListener('keydown', handleKeyDown);
    };
  }, [onExit]);

  return (
    <div
      className="rounded border border-input bg-background px-2 py-1 text-xs leading-relaxed text-foreground focus-within:ring-2 focus-within:ring-ring [&_.editor-footnoteDefinition]:mt-0 [&_[data-slot=footnote-backlink]]:hidden [&_[data-slot=footnote-definition-label]]:hidden"
      data-slot="tufte-sidenote-editor"
      ref={containerRef}
    >
      <EditorRoot editor={modelEditor} readOnly={readOnly}>
        <PlateView
          aria-label={`Edit sidenote [${refId}]`}
          className="min-h-8 outline-none"
          readOnly={readOnly}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        />
        <SidenoteLensFocus refId={refId} />
      </EditorRoot>
    </div>
  );
}

function SidenoteLabel({ refId }: { refId: string }) {
  const label = useFootnoteLabel({ ref: refId });

  return (
    <span className="font-semibold text-foreground tabular-nums">{label}</span>
  );
}

const SIDENOTE_RAIL_STYLES = {
  lg: {
    layout: 'lg:grid lg:grid-cols-[minmax(0,1fr)_240px] lg:gap-8',
    notes: 'lg:[&_[data-slot="footnote-definition"]]:hidden',
    rail: 'lg:block',
  },
  xl: {
    layout: 'xl:grid xl:grid-cols-[minmax(0,1fr)_208px] xl:gap-6',
    notes: 'xl:[&_[data-slot="footnote-definition"]]:hidden',
    rail: 'xl:block',
  },
} as const;

/**
 * Tufte margin sidenote layout over live `BaseFootnotePlugin` definitions.
 *
 * Keeps editable `FootnoteDefinitionElement` blocks intact at the document root
 * (`slice: { endMatter: true }`) and projects a collision-free right-margin rail
 * from `breakpoint` up, aligned to each note's first reference anchor (`layoutMarginEls` bump),
 * with click-to-edit in place via `createPageFootnotesLens`.
 */
export function TufteSidenoteLayout({
  breakpoint = 'lg',
  children,
  enabled = true,
  className,
}: {
  /** Use `xl` when a sidebar shares the row, so the prose keeps its measure. */
  breakpoint?: keyof typeof SIDENOTE_RAIL_STYLES;
  children: React.ReactNode;
  className?: string;
  enabled?: boolean;
}) {
  const railStyles = SIDENOTE_RAIL_STYLES[breakpoint];
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const cardRefs = React.useRef<Map<string, HTMLDivElement>>(new Map());
  const [positions, setPositions] = React.useState<
    Readonly<Record<string, number>>
  >({});
  const [railMinHeight, setRailMinHeight] = React.useState(0);
  const [editingRef, setEditingRef] = React.useState<string | null>(null);
  const [prevReadOnly, setPrevReadOnly] = React.useState(readOnly);
  if (prevReadOnly !== readOnly) {
    setPrevReadOnly(readOnly);
    if (readOnly && editingRef !== null) {
      setEditingRef(null);
    }
  }

  const definitions = useEditorSelector(
    () => {
      if (!hasPlugin(editor, FootnotePlugin)) {
        return [] as Array<{ locked: boolean; ref: string; text: string }>;
      }
      const defs = footnoteDefinitions(editor);
      const seen = new Set<string>();
      const out: Array<{ locked: boolean; ref: string; text: string }> = [];
      for (const def of defs) {
        const { node } = def;
        const ref = typeof node.ref === 'string' ? node.ref : '';
        if (!ref || seen.has(ref)) continue;
        seen.add(ref);
        const text = extractPlainText(node).trim();
        const locked = Boolean(
          hasPlugin(editor, LockPlugin) && isLocked(editor, def.key)
        );
        out.push({ locked, ref, text });
      }
      return out;
    },
    {
      equalityFn: (a, b) =>
        a.length === b.length &&
        a.every(
          (item, i) =>
            item.ref === b[i]?.ref &&
            item.text === b[i]?.text &&
            item.locked === b[i]?.locked
        ),
    }
  );
  if (
    editingRef !== null &&
    !definitions.some((def) => def.ref === editingRef && !def.locked)
  ) {
    setEditingRef(null);
  }

  const recomputePositions = React.useCallback(() => {
    const container = containerRef.current;
    if (!container || !enabled) return;
    const containerRect = container.getBoundingClientRect();
    const measured = definitions.map((def, idx) => {
      const anchorEl = container.querySelector(
        `[data-footnote-ref="${CSS.escape(def.ref)}"], [data-editor-html-footnote-ref="${CSS.escape(def.ref)}"]`
      );
      let desiredTop = Number.POSITIVE_INFINITY;
      if (anchorEl instanceof HTMLElement) {
        const rect = anchorEl.getBoundingClientRect();
        desiredTop = Math.max(0, Math.round(rect.top - containerRect.top - 4));
      }
      return { def, desiredTop, idx };
    });
    measured.sort((a, b) =>
      a.desiredTop !== b.desiredTop
        ? a.desiredTop - b.desiredTop
        : a.idx - b.idx
    );

    const next: Record<string, number> = {};
    let lastBottom = 0;

    for (const { def, desiredTop } of measured) {
      const targetTop = Number.isFinite(desiredTop) ? desiredTop : lastBottom;
      const placedTop = Math.max(targetTop, lastBottom);
      next[def.ref] = placedTop;
      const cardEl = cardRefs.current.get(def.ref);
      const height = cardEl ? cardEl.getBoundingClientRect().height : 64;
      lastBottom = placedTop + height + 12;
    }

    setRailMinHeight(Math.max(0, Math.ceil(lastBottom)));
    setPositions((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((k) => prev[k] === next[k])
      ) {
        return prev;
      }
      return next;
    });
  }, [definitions, enabled]);

  React.useLayoutEffect(() => {
    if (!enabled) return undefined;
    recomputePositions();
    const container = containerRef.current;
    if (!container) return undefined;
    return observeResize(container, () => recomputePositions());
  }, [editingRef, enabled, recomputePositions]);

  return (
    <div
      className={cn('relative', enabled && railStyles.layout, className)}
      data-slot="tufte-sidenote-layout"
      ref={containerRef}
    >
      <div className={cn('min-w-0', enabled && railStyles.notes)}>
        {children}
      </div>
      {enabled && definitions.length > 0 && (
        <aside
          aria-label="Margin sidenotes"
          className={cn('relative hidden', railStyles.rail)}
          data-slot="tufte-sidenote-rail"
          style={{ minHeight: railMinHeight > 0 ? railMinHeight : undefined }}
        >
          {definitions.map((def) => {
            const top = positions[def.ref] ?? 0;
            const isEditing = !readOnly && editingRef === def.ref;
            return (
              <div
                className={cn(
                  'absolute inset-x-0 rounded-md border bg-muted/40 p-2.5 text-xs leading-relaxed text-muted-foreground transition-[top] duration-150',
                  isEditing
                    ? 'border-ring text-foreground shadow-xs'
                    : 'border-border/70 hover:border-border hover:text-foreground'
                )}
                data-sidenote-ref={def.ref}
                data-state={isEditing ? 'editing' : 'idle'}
                key={def.ref}
                ref={(el) => {
                  if (el) cardRefs.current.set(def.ref, el);
                  else cardRefs.current.delete(def.ref);
                }}
                style={{ top }}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <SidenoteLabel refId={def.ref} />
                  <div className="flex items-center gap-1">
                    <button
                      className="rounded px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                      onClick={() => {
                        setEditingRef(null);
                        if (hasPlugin(editor, FootnotePlugin)) {
                          footnoteFocusReference(editor, {
                            index: 0,
                            ref: def.ref,
                          });
                        }
                      }}
                      title="Back to text"
                      type="button"
                    >
                      ↩
                    </button>
                    {!readOnly && (
                      <button
                        className="rounded px-1 text-xs font-medium text-foreground underline decoration-foreground/35 underline-offset-2 hover:bg-accent hover:decoration-foreground disabled:pointer-events-none disabled:opacity-50"
                        disabled={def.locked}
                        onClick={() => {
                          if (isEditing) {
                            setEditingRef(null);
                            if (hasPlugin(editor, FootnotePlugin)) {
                              footnoteFocusReference(editor, {
                                index: 0,
                                ref: def.ref,
                              });
                            }
                            return;
                          }
                          setEditingRef(def.ref);
                        }}
                        type="button"
                      >
                        {isEditing ? 'Done' : 'Edit'}
                      </button>
                    )}
                  </div>
                </div>
                {isEditing ? (
                  <SidenoteInlineEditor
                    onExit={() => {
                      setEditingRef(null);
                      requestAnimationFrame(() => {
                        if (hasPlugin(editor, FootnotePlugin)) {
                          footnoteFocusReference(editor, {
                            index: 0,
                            ref: def.ref,
                          });
                        }
                      });
                    }}
                    readOnly={readOnly}
                    refId={def.ref}
                  />
                ) : readOnly || def.locked ? (
                  <p className="break-words">{def.text || 'Empty note'}</p>
                ) : (
                  <button
                    className="w-full cursor-text text-left break-words"
                    onClick={() => setEditingRef(def.ref)}
                    type="button"
                  >
                    {def.text || 'Empty note'}
                  </button>
                )}
              </div>
            );
          })}
        </aside>
      )}
    </div>
  );
}

function extractPlainText(node: unknown): string {
  if (typeof node !== 'object' || node === null) return '';
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === 'string') return rec.text;
  if (!Array.isArray(rec.children)) return '';
  return rec.children.map(extractPlainText).join('');
}

const STYLE_LABELS: Readonly<Record<CitationStyleId, string>> = {
  apa: 'APA 7th',
  bluebook: 'Bluebook',
  'chicago-author-date': 'Chicago',
  ieee: 'IEEE',
};

/**
 * Live bibliography and BibTeX import panel synced to `CitationWorkspaceProvider`.
 */
export function BibliographyPanel({ className }: { className?: string }) {
  const { bibliography, index, setBibliography, setStyle, style } =
    useCitationWorkspace();
  const [bibInput, setBibInput] = React.useState('');
  const [importOpen, setImportOpen] = React.useState(false);
  const [importNotice, setImportNotice] = React.useState<string | null>(null);

  const formattedEntries = React.useMemo(
    () => formatBibliography(index, { style }),
    [index, style]
  );

  const issueDiagnostics = React.useMemo(
    () => index.diagnostics.filter((d) => d.code !== 'uncited-entry'),
    [index.diagnostics]
  );

  const handleImport = () => {
    const parsed = parseBibTeX(bibInput);
    if (parsed.entries.length === 0) {
      setImportNotice(
        parsed.diagnostics[0]?.message ?? 'No valid BibTeX entries found.'
      );
      return;
    }
    const existing = new Set(bibliography.map((e) => e.id));
    const merged = [
      ...bibliography,
      ...parsed.entries.filter((e) => !existing.has(e.id)),
    ];
    const addedCount = merged.length - bibliography.length;
    setBibliography(merged);
    setBibInput('');
    setImportOpen(false);
    setImportNotice(
      addedCount === 0
        ? 'All imported BibTeX entries already exist.'
        : `Added ${addedCount} BibTeX ${addedCount === 1 ? 'entry' : 'entries'}.`
    );
  };

  return (
    <section
      className={cn(
        'rounded-lg border border-border bg-card p-4 text-sm',
        className
      )}
      data-slot="bibliography-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
        <div className="flex items-center gap-2">
          <BookOpenCheck className="size-4 text-foreground" />
          <h3 className="font-semibold text-foreground">
            References ({formattedEntries.length})
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div
            aria-label="Citation style"
            className="inline-flex items-center gap-0.5 rounded-md border border-border/60 bg-muted/50 p-0.5"
            role="group"
          >
            {CITATION_STYLES.map((s) => (
              <button
                aria-pressed={style === s}
                className={cn(
                  'h-6 rounded-sm px-2 text-xs font-medium whitespace-nowrap transition-colors',
                  style === s
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                key={s}
                onClick={() => setStyle(s)}
                type="button"
              >
                {STYLE_LABELS[s]}
              </button>
            ))}
          </div>
          <Button
            className="h-7 px-2.5 text-xs"
            onClick={() => setImportOpen((v) => !v)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {importOpen ? 'Close .bib' : '+ BibTeX'}
          </Button>
        </div>
      </div>

      {importOpen && (
        <div className="mt-3 space-y-2 rounded-md border border-border bg-muted/40 p-3">
          <textarea
            className="w-full rounded border border-border bg-background p-2 font-mono text-xs"
            onChange={(e) => setBibInput(e.target.value)}
            placeholder="@article{key2025, author={Smith, Jane}, title={...}, year={2025}}"
            rows={4}
            value={bibInput}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              Paste one or more BibTeX entries
            </span>
            <Button
              onClick={handleImport}
              size="sm"
              type="button"
              variant="secondary"
            >
              Import entries
            </Button>
          </div>
        </div>
      )}

      {importNotice && (
        <p className="mt-2 text-xs text-muted-foreground">{importNotice}</p>
      )}

      {issueDiagnostics.length > 0 && (
        <div className="mt-3 space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-300">
          {issueDiagnostics.map((d) => (
            <div
              className="flex items-center gap-1.5"
              key={`${d.code}-${d.key ?? 'none'}-${d.message}`}
            >
              <TriangleAlert className="size-3.5 shrink-0" />
              <span>{d.message}</span>
            </div>
          ))}
        </div>
      )}

      {formattedEntries.length === 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">
          No bibliography entries cited yet. Type <code>[@</code> to cite a
          reference.
        </p>
      ) : (
        <ol className="mt-3 space-y-2 text-xs leading-relaxed text-foreground">
          {formattedEntries.map((item) => {
            const isIeee = style === 'ieee';
            const hasHangingIndent =
              style === 'apa' || style === 'chicago-author-date';
            const ieeePrefix = `[${item.citationNumber}] `;
            const renderParts = (
              parts: typeof item.parts,
              stripPrefix?: string
            ) => {
              if (!parts) {
                return stripPrefix && item.text.startsWith(stripPrefix)
                  ? item.text.slice(stripPrefix.length)
                  : item.text;
              }
              return parts.map((part, partIndex) => {
                const text =
                  partIndex === 0 &&
                  stripPrefix &&
                  part.text.startsWith(stripPrefix)
                    ? part.text.slice(stripPrefix.length)
                    : part.text;
                if (!text) return null;
                return part.italic ? (
                  <em key={partIndex}>{text}</em>
                ) : (
                  <React.Fragment key={partIndex}>{text}</React.Fragment>
                );
              });
            };

            return (
              <li
                className={cn(
                  'rounded px-2 py-1 transition-colors hover:bg-muted/50',
                  hasHangingIndent && 'ps-8 -indent-6',
                  isIeee && 'flex items-baseline gap-2'
                )}
                id={`bib-${item.id}`}
                key={item.id}
              >
                {isIeee ? (
                  <>
                    <span className="shrink-0 tabular-nums">
                      [{item.citationNumber}]
                    </span>
                    <span className="min-w-0">
                      {renderParts(item.parts, ieeePrefix)}
                    </span>
                  </>
                ) : (
                  renderParts(item.parts)
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/**
 * Lists every pinned claim against its source passage, flagged claims first.
 * `Inspect` reveals the claim in the document and quotes the source in the card.
 */
export function DiligenceGroundingPanel({ className }: { className?: string }) {
  const {
    dismissInspection,
    grounding,
    inspectFinding,
    inspectedKey,
    panelRef,
    resolvedKey,
  } = useCitationWorkspace();

  // A closed panel must not leave its claim highlighted in the document.
  React.useEffect(() => dismissInspection, [dismissInspection]);

  if (!grounding) return null;

  const findings = grounding.findings.filter((f) => f.kind === 'reference');
  const flagged = findings.filter(isFlaggedFinding);
  const tone = flagged.length === 0 ? 'emerald' : 'rose';

  return (
    <section
      className={cn(
        'rounded-lg border border-border bg-card p-3 text-xs',
        className
      )}
      data-slot="diligence-grounding-panel"
      ref={panelRef}
    >
      <div className="flex items-center justify-between gap-2 px-0.5 pb-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-foreground" />
          <h3 className="text-sm font-semibold text-foreground">Verifier</h3>
        </div>
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium',
            TONE_STYLES[tone].badge
          )}
        >
          {flagged.length === 0 ? (
            <>
              <Check className="size-3" />
              All verified
            </>
          ) : (
            <>
              <TriangleAlert className="size-3" />
              {flagged.length} flagged
            </>
          )}
        </span>
      </div>

      <div className="space-y-2">
        {[
          ...flagged,
          ...findings.filter((finding) => !isFlaggedFinding(finding)),
        ].map((finding) => {
          const key = getFindingKey(finding);
          const inspected = key === inspectedKey;

          return (
            <div
              className={cn(
                'rounded-md border p-2.5 transition-colors',
                key === resolvedKey
                  ? 'border-emerald-500/40 bg-emerald-500/10'
                  : isFlaggedFinding(finding)
                    ? 'border-rose-300 bg-rose-500/5 dark:border-rose-500/30'
                    : 'border-border/70 bg-muted/30'
              )}
              data-state={inspected ? 'inspected' : 'idle'}
              key={key}
            >
              <GroundingFindingBody expanded={inspected} finding={finding}>
                <Button
                  aria-expanded={inspected}
                  aria-pressed={inspected}
                  className="h-7 px-2 text-xs max-lg:h-9"
                  onClick={() =>
                    inspected ? dismissInspection() : inspectFinding(finding)
                  }
                  size="sm"
                  type="button"
                  variant={inspected ? 'secondary' : 'outline'}
                >
                  <FileText className="size-3" />
                  {inspected ? 'Hide source' : 'Inspect'}
                </Button>
              </GroundingFindingBody>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Grounding status bar for layouts with no panel beside the document.
 * `Inspect` opens the first flagged finding at its claim.
 */
export function DiligenceGroundingAlert({ className }: { className?: string }) {
  const { describeFinding, fixFinding, grounding, inspectFinding } =
    useCitationWorkspace();
  const readOnly = useEditorReadOnly();

  if (!grounding) return null;

  const findings = grounding.findings.filter((f) => f.kind === 'reference');
  const flagged = findings.filter(isFlaggedFinding);

  if (findings.length === 0) return null;
  if (flagged.length === 0) {
    return (
      <div
        className={cn(
          'flex min-h-14 items-center gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs',
          className
        )}
        data-slot="diligence-grounding-alert"
        role="status"
      >
        <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
        <p className="font-medium text-foreground">
          All {findings.length} claims match their sources
        </p>
      </div>
    );
  }

  const [first] = flagged;
  const corrections = resolveCorrections(first);

  return (
    <div
      className={cn(
        'flex min-h-14 items-center gap-2 rounded-lg border border-rose-300 bg-rose-500/5 px-3 py-2 text-xs dark:border-rose-500/30',
        className
      )}
      data-slot="diligence-grounding-alert"
      role="status"
    >
      <span className="size-2 shrink-0 rounded-full bg-rose-500" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-foreground">
          {describeFinding(first).title}
          {flagged.length > 1 && ` +${flagged.length - 1}`}
        </p>
        <p className="truncate text-muted-foreground">
          {corrections
            ? `Draft ${corrections.map(({ from }) => from).join(', ')} · Source ${corrections.map(({ to }) => to).join(', ')}`
            : (STATUS_COPY[first.status].message ??
              'The draft does not match its source.')}
        </p>
      </div>
      <Button
        className="h-9 shrink-0 px-3 text-xs"
        onClick={() => inspectFinding(first)}
        size="sm"
        type="button"
        variant="outline"
      >
        <FileText className="size-3" />
        Inspect
      </Button>
      {corrections && !readOnly && (
        <Button
          className="h-9 shrink-0 px-3 text-xs"
          onClick={() => fixFinding(first)}
          size="sm"
          type="button"
          variant="default"
        >
          Fix
        </Button>
      )}
    </div>
  );
}

export const CitationKit = [
  CitationTargetPlugin,
  CitationPlugin,
  nodeView({
    component: CitationElement,
    type: CitationPlugin.key,
  }),
  slotView('afterEditable', CitationCombobox),
  CitationGroundingPlugin,
];
