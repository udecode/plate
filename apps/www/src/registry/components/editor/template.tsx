'use client';

import {
  CheckIcon,
  Code2Icon,
  DownloadIcon,
  FileCodeIcon,
  FileTextIcon,
  FileUp,
  ListPlusIcon,
  LockIcon,
  PencilLine,
  PlusIcon,
  RotateCcw,
  Trash2Icon,
  UsersIcon,
} from 'lucide-react';
import {
  createEditor,
  type DocumentValue,
  type EditorDocumentValue,
  type ElementNode,
  type PluginReference,
  nodesAbove,
  nodesBlock,
  nodesSet,
  nodesUnset,
  valueGet,
} from 'platejs';
import {
  applyFieldValues,
  type FieldRefusal,
  type FieldSubmission,
  type FieldValue,
  readFieldAnswers,
  readFields,
  fieldInsert,
} from 'platejs/field';
import {
  BaseLockPlugin,
  lockNodes,
  toggleLock,
  unlockNodes,
  isOwnLocked,
} from 'platejs/lock';
import { useIsOwnLocked } from 'platejs/lock/react';
import { toReactPlugin, useEditor, useModelEditor } from 'platejs/react';
import { EditorStatic, renderStaticHtml } from 'platejs/static';
import {
  compileTemplate,
  extractTemplateSchema,
  isTemplateClauseRule,
  runBatchMailMerge,
  type TemplateClauseRule,
  type TemplateCondition,
  type TemplateDocumentInput,
  type TemplateMergeRow,
  type TemplateSchemaSummary,
} from 'platejs/template';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { observeResize } from '@/registry/lib/resize-observer';

import { BasicBlocksKit } from './basic-blocks';
import { BaseBasicBlocksKit } from './basic-blocks-static';
import { BasicMarksKit } from './basic-marks';
import { BaseBasicMarksKit } from './basic-marks-static';
import { DetailsKit } from './details';
import { BaseDetailsKit } from './details-static';
import { FieldKit } from './field';
import { BaseFieldKit } from './field-static';
import { LockKit } from './lock';
import { TableKit } from './table';
import { BaseTableKit } from './table-static';
import { BaseTemplateRulePlugin, TEMPLATE_RULE_KEY } from './template-plugin';

const DEFAULT_STATIC_PLUGINS: readonly PluginReference[] = [
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
  ...BaseDetailsKit,
  ...BaseTableKit,
  ...BaseFieldKit,
  BaseLockPlugin,
];

function formatVariableLabel(name: string): string {
  return name
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join(' ');
}

function formatConditionLabel(condition: TemplateCondition): string {
  if ('all' in condition) {
    return condition.all.map(formatConditionLabel).join(' AND ');
  }
  if ('any' in condition) {
    return condition.any.map(formatConditionLabel).join(' OR ');
  }
  if ('not' in condition) {
    return `NOT (${formatConditionLabel(condition.not)})`;
  }
  if (condition.op === 'filled' || condition.op === 'blank') {
    return `${condition.var} ${condition.op}`;
  }
  return `${condition.var} ${condition.op} ${String(condition.value ?? '')}`;
}

export function formatTemplateRuleLabel(rule: TemplateClauseRule): string {
  const parts: string[] = [];
  if (rule.if) parts.push(`IF ${formatConditionLabel(rule.if)}`);
  else if (rule.elseIf) {
    parts.push(`ELSE IF ${formatConditionLabel(rule.elseIf)}`);
  } else if (rule.else) parts.push('ELSE');
  if (rule.repeat) {
    parts.push(`REPEAT ${rule.repeat}${rule.as ? ` AS ${rule.as}` : ''}`);
  }
  return parts.join(' · ');
}

const TEMPLATE_RULE_EXCLUDED_TYPES = new Set([
  'summary',
  'tableCell',
  'tableHeaderCell',
]);

/**
 * React plugin for `templateRule` block properties. Attaches edit-only visual
 * indicators directly through `inject.nodeProps` so `tableRow` and `details`
 * keep valid native HTML structure with zero wrapper DOM nodes.
 */
export const TemplateRulePlugin = toReactPlugin(BaseTemplateRulePlugin, {
  editOnly: { inject: true },
  inject: {
    isBlock: true,
    nodeProps: {
      nodeKey: TEMPLATE_RULE_KEY,
      transformProps: ({
        element,
        nodeValue,
      }: {
        readonly element?: ElementNode;
        readonly nodeValue: unknown;
      }) => {
        if (
          !element ||
          TEMPLATE_RULE_EXCLUDED_TYPES.has(element.type) ||
          !isTemplateClauseRule(nodeValue)
        ) {
          return {};
        }

        const kind = nodeValue.repeat
          ? 'repeat'
          : nodeValue.else
            ? 'else'
            : nodeValue.elseIf
              ? 'else-if'
              : 'if';
        const label = formatTemplateRuleLabel(nodeValue);
        const isRow = element.type === 'tableRow';

        return {
          'aria-label': label,
          className: isRow
            ? 'bg-emerald-500/8 outline-1 outline-dashed outline-emerald-500/50'
            : kind === 'else'
              ? 'border-l-2 border-amber-500/70 bg-amber-500/5 pl-2'
              : 'border-l-2 border-indigo-500/70 bg-indigo-500/5 pl-2',
          'data-template-rule': kind,
          'data-template-rule-label': label,
        };
      },
    },
  },
});

export const TemplateKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...DetailsKit,
  ...TableKit,
  ...FieldKit,
  ...LockKit,
  TemplateRulePlugin,
];

function stripFieldAnswers(doc: TemplateDocumentInput): TemplateDocumentInput {
  const walk = (nodes: readonly unknown[]): unknown[] =>
    nodes.map((node) => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
      const record = node as Record<string, unknown>;
      const next: Record<string, unknown> = { ...record };
      if (next.type === 'field') {
        delete next.value;
      }
      if (Array.isArray(next.children)) {
        next.children = walk(next.children);
      }
      return next;
    });

  return {
    children: walk(doc.children),
    ...(doc.meta ? { meta: doc.meta } : {}),
    ...(doc.records ? { records: doc.records } : {}),
    ...(doc.roots
      ? {
          roots: Object.fromEntries(
            Object.entries(doc.roots).map(([k, v]) => [k, walk(v)])
          ),
        }
      : {}),
  };
}

/**
 * Authoring toolbar dropdown for inserting variables/signature fields,
 * attaching `if` / `else` / `repeat` clause rules (handling locked blocks
 * cleanly via unlock -> set -> relock), and toggling boilerplate block locks.
 */
export function TemplateToolbarButton() {
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const isLocked = useIsOwnLocked();

  const applyRuleToCurrentBlock = (rule: TemplateClauseRule | undefined) => {
    const ancestorEntry =
      rule === undefined
        ? nodesAbove(editor, {
            match: (n) =>
              (n as Record<string, unknown>).templateRule !== undefined,
          })
        : rule.repeat
          ? nodesAbove(editor, {
              match: (n) => (n as Record<string, unknown>).type === 'tableRow',
            })
          : undefined;
    const blockEntry = ancestorEntry ?? nodesBlock(editor);
    if (!blockEntry) return;
    const [blockNode, blockPath] = blockEntry;
    const blockType =
      typeof (blockNode as Record<string, unknown>).type === 'string'
        ? ((blockNode as Record<string, unknown>).type as string)
        : '';
    if (
      blockType === 'summary' ||
      blockType === 'tableCell' ||
      blockType === 'tableHeaderCell'
    ) {
      return;
    }
    const lockedPaths: number[][] = [];
    for (let depth = 1; depth <= blockPath.length; depth += 1) {
      const ancestorPath = blockPath.slice(0, depth);
      if (isOwnLocked(editor, ancestorPath)) {
        lockedPaths.push(ancestorPath);
      }
    }
    if (lockedPaths.length > 0) {
      editor.update((tx) => {
        for (const p of lockedPaths) {
          unlockNodes(tx, { at: p });
        }
      });
    }
    editor.update((tx) => {
      if (rule === undefined) {
        nodesUnset(tx, 'templateRule', { at: blockPath });
      } else {
        nodesSet(tx, { templateRule: rule }, { at: blockPath });
      }
    });
    if (lockedPaths.length > 0) {
      editor.update((tx) => {
        for (let i = lockedPaths.length - 1; i >= 0; i -= 1) {
          lockNodes(tx, { at: lockedPaths[i] });
        }
      });
    }
  };

  const insertVariable = (
    role: string,
    kind: 'date' | 'number' | 'signature' | 'text',
    label: string,
    name: string
  ) => {
    modelEditor.update((tx) => {
      fieldInsert(tx, {
        kind,
        label,
        name,
        required: true,
        role,
      });
    });
  };

  return (
    <div className="flex items-center gap-1">
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger>
          <ToolbarButton
            isDropdown
            tooltip="Insert template variable or clause rule"
          >
            <Code2Icon className="size-4" />
            <span className="ml-1 text-xs">Template</span>
          </ToolbarButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuLabel>Insert Variable / Slot</DropdownMenuLabel>
          <DropdownMenuItem
            onSelect={() =>
              insertVariable('app', 'text', 'Company Name', 'company_name')
            }
          >
            <FileCodeIcon className="mr-2 size-4" />
            App variable (company_name)
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              insertVariable(
                'client',
                'signature',
                'Client Signature',
                'client_signature'
              )
            }
          >
            <UsersIcon className="mr-2 size-4" />
            Client signature slot
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              insertVariable(
                'vendor',
                'signature',
                'Vendor Signature',
                'vendor_signature'
              )
            }
          >
            <UsersIcon className="mr-2 size-4" />
            Vendor signature slot
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Clause Rule on Block</DropdownMenuLabel>
          <DropdownMenuItem
            onSelect={() =>
              applyRuleToCurrentBlock({
                if: { op: 'equals', value: 'EU', var: 'jurisdiction' },
              })
            }
          >
            IF jurisdiction = EU
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => applyRuleToCurrentBlock({ else: true })}
          >
            ELSE branch
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              applyRuleToCurrentBlock({ as: 'item', repeat: 'line_items' })
            }
          >
            <ListPlusIcon className="mr-2 size-4" />
            REPEAT line_items
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => applyRuleToCurrentBlock(undefined)}>
            Clear clause rule
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ToolbarButton
        onClick={() => {
          editor.update((tx) => {
            toggleLock(tx);
          });
        }}
        pressed={isLocked}
        tooltip={
          isLocked ? 'Unlock boilerplate clause' : 'Lock boilerplate clause'
        }
      >
        <LockIcon className={cn('size-4', !isLocked && 'opacity-60')} />
      </ToolbarButton>
    </div>
  );
}

/**
 * Interactive signature input storing a clean typed signer string in `field.value`
 * (compatible with `FieldElementStatic` and `exportDocx`) alongside an optional
 * local drawn preview canvas that stays outside `field.value`.
 */
function getCanvasPoint(
  canvas: HTMLCanvasElement,
  event: React.PointerEvent<HTMLCanvasElement>
) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
  const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
  return {
    x: (event.clientX - rect.left) * scaleX,
    y: (event.clientY - rect.top) * scaleY,
  };
}

function SignaturePadInput({
  id,
  label,
  onChange,
  value,
}: {
  id: string;
  label: string;
  onChange: (value: string) => void;
  value: string;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const drawingRef = React.useRef(false);
  const [hasStroke, setHasStroke] = React.useState(false);

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const point = getCanvasPoint(canvas, event);
    drawingRef.current = true;
    ctx.strokeStyle = 'currentColor';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(point.x, point.y);
    setHasStroke(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const point = getCanvasPoint(canvas, event);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    setHasStroke(false);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Label className="text-xs font-medium" htmlFor={id}>
        {label}
      </Label>
      <Input
        aria-label={label}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Type full legal name"
        value={value}
      />
      <div className="relative rounded-md border border-dashed bg-muted/20 p-1">
        <canvas
          aria-label={`${label} visual preview pad`}
          className="h-14 w-full cursor-crosshair touch-none text-foreground"
          height={56}
          onPointerDown={handlePointerDown}
          onPointerLeave={handlePointerUp}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          ref={canvasRef}
          width={280}
        />
        <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
          <span className="font-serif italic">
            {value || 'Draw visual mark or type name above'}
          </span>
          {hasStroke && (
            <button
              className="underline hover:text-foreground"
              onClick={clearCanvas}
              type="button"
            >
              Clear pad
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export type TemplateExtractionSectionTone =
  | 'amber'
  | 'blue'
  | 'purple'
  | 'teal';

export type TemplateSourceSpan = Readonly<{
  end?: number;
  fieldKey: string;
  id: string;
  label?: string;
  quote: string;
  section: string;
  start?: number;
  tone: TemplateExtractionSectionTone;
}>;

export type TemplateFieldProvenance = Readonly<{
  confidence: number;
  fieldKey: string;
  inferred?: boolean;
  label?: string;
  rationale?: string;
  section: string;
  spanId?: string;
  tone: TemplateExtractionSectionTone;
  value: unknown;
}>;

export type TemplateExtractionReceipt = Readonly<{
  cost?: string;
  latency?: string;
  model: string;
}>;

export type TemplateSourceExtraction = Readonly<{
  fields: readonly TemplateFieldProvenance[];
  fileName: string;
  receipt?: TemplateExtractionReceipt;
  sourceText: string;
  spans: readonly TemplateSourceSpan[];
}>;

export type ProvenanceBezierGeometry = Readonly<{
  endX: number;
  endY: number;
  path: string;
  startX: number;
  startY: number;
}>;

type ResolvedSourceSegment =
  | Readonly<{ kind: 'span'; span: TemplateSourceSpan; text: string }>
  | Readonly<{ kind: 'text'; text: string }>;

type ConfidenceHistogramBar = Readonly<{
  confidence: number;
  fieldKey: string;
  heightPct: number;
  id: string;
  label: string;
  needsCheck: boolean;
  tone: TemplateExtractionSectionTone | 'verified';
}>;

type IntakeViewTab = 'fields' | 'json' | 'schema';

const LOW_CONFIDENCE_THRESHOLD = 85;

const SECTION_TONE_STYLES: Readonly<
  Record<
    TemplateExtractionSectionTone,
    Readonly<{
      dot: string;
      jsonHover: string;
      mark: string;
      markActive: string;
      sparkBar: string;
      stroke: string;
    }>
  >
> = {
  amber: {
    dot: 'bg-amber-500',
    jsonHover: 'bg-amber-500/12 text-foreground',
    mark: 'bg-amber-500/15 text-amber-950 ring-1 ring-amber-500/35 dark:bg-amber-500/20 dark:text-amber-100',
    markActive:
      'bg-amber-500/25 text-amber-950 ring-2 ring-amber-500 dark:bg-amber-500/30 dark:text-amber-50',
    sparkBar: 'bg-amber-500',
    stroke: '#f59e0b',
  },
  blue: {
    dot: 'bg-blue-500',
    jsonHover: 'bg-blue-500/12 text-foreground',
    mark: 'bg-blue-500/12 text-blue-950 ring-1 ring-blue-500/30 dark:bg-blue-500/20 dark:text-blue-100',
    markActive:
      'bg-blue-500/22 text-blue-950 ring-2 ring-blue-500 dark:bg-blue-500/30 dark:text-blue-50',
    sparkBar: 'bg-blue-500/80',
    stroke: '#3b82f6',
  },
  purple: {
    dot: 'bg-purple-500',
    jsonHover: 'bg-purple-500/12 text-foreground',
    mark: 'bg-purple-500/12 text-purple-950 ring-1 ring-purple-500/30 dark:bg-purple-500/20 dark:text-purple-100',
    markActive:
      'bg-purple-500/22 text-purple-950 ring-2 ring-purple-500 dark:bg-purple-500/30 dark:text-purple-50',
    sparkBar: 'bg-purple-500/80',
    stroke: '#a855f7',
  },
  teal: {
    dot: 'bg-teal-500',
    jsonHover: 'bg-teal-500/12 text-foreground',
    mark: 'bg-teal-500/12 text-teal-950 ring-1 ring-teal-500/30 dark:bg-teal-500/20 dark:text-teal-100',
    markActive:
      'bg-teal-500/22 text-teal-950 ring-2 ring-teal-500 dark:bg-teal-500/30 dark:text-teal-50',
    sparkBar: 'bg-teal-500/80',
    stroke: '#14b8a6',
  },
};

const VERIFIED_STROKE = '#10b981';

function needsProvenanceReview(field: TemplateFieldProvenance): boolean {
  return field.inferred === true || field.confidence < LOW_CONFIDENCE_THRESHOLD;
}

function prefersReducedMotion(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function resolveSourceSegments(
  sourceText: string,
  spans: readonly TemplateSourceSpan[]
): readonly ResolvedSourceSegment[] {
  if (!sourceText) return [];
  const located: Array<{
    end: number;
    span: TemplateSourceSpan;
    start: number;
  }> = [];

  for (const span of spans) {
    let start =
      typeof span.start === 'number' &&
      span.start >= 0 &&
      span.start < sourceText.length
        ? span.start
        : -1;
    let end =
      typeof span.end === 'number' &&
      span.end > start &&
      span.end <= sourceText.length
        ? span.end
        : -1;

    if (start < 0 || end <= start) {
      if (!span.quote) continue;
      const found = sourceText.indexOf(span.quote);
      if (found === -1) continue;
      start = found;
      end = found + span.quote.length;
    }

    located.push({ end, span, start });
  }

  located.sort((a, b) => a.start - b.start || a.end - b.end);

  const segments: ResolvedSourceSegment[] = [];
  let cursor = 0;

  for (const entry of located) {
    if (entry.start < cursor) continue;
    if (entry.start > cursor) {
      segments.push({
        kind: 'text',
        text: sourceText.slice(cursor, entry.start),
      });
    }
    segments.push({
      kind: 'span',
      span: entry.span,
      text: sourceText.slice(entry.start, entry.end),
    });
    cursor = entry.end;
  }

  if (cursor < sourceText.length) {
    segments.push({
      kind: 'text',
      text: sourceText.slice(cursor),
    });
  }

  return segments;
}

export function computeProvenanceBezier(
  sourceRect: Pick<
    DOMRect,
    'bottom' | 'height' | 'left' | 'right' | 'top' | 'width'
  >,
  targetRect: Pick<
    DOMRect,
    'bottom' | 'height' | 'left' | 'right' | 'top' | 'width'
  >,
  containerRect: Pick<DOMRect, 'left' | 'top'>,
  sourceClipRect?: Pick<DOMRect, 'bottom' | 'top'>,
  targetClipRect?: Pick<DOMRect, 'bottom' | 'top'>
): ProvenanceBezierGeometry | null {
  if (sourceRect.width <= 0 && sourceRect.height <= 0) return null;
  if (targetRect.width <= 0 && targetRect.height <= 0) return null;

  if (
    sourceClipRect &&
    (sourceRect.bottom < sourceClipRect.top ||
      sourceRect.top > sourceClipRect.bottom)
  ) {
    return null;
  }
  if (
    targetClipRect &&
    (targetRect.bottom < targetClipRect.top ||
      targetRect.top > targetClipRect.bottom)
  ) {
    return null;
  }

  const forward = targetRect.left >= sourceRect.right - 4;
  const reverse = sourceRect.left >= targetRect.right - 4;
  if (!forward && !reverse) return null;

  const rawStartY = sourceRect.top + sourceRect.height / 2;
  const rawEndY = targetRect.top + targetRect.height / 2;

  const clampedStartY = sourceClipRect
    ? Math.min(
        sourceClipRect.bottom - 2,
        Math.max(sourceClipRect.top + 2, rawStartY)
      )
    : rawStartY;
  const clampedEndY = targetClipRect
    ? Math.min(
        targetClipRect.bottom - 2,
        Math.max(targetClipRect.top + 2, rawEndY)
      )
    : rawEndY;

  const startX =
    (forward ? sourceRect.right : sourceRect.left) - containerRect.left;
  const startY = clampedStartY - containerRect.top;
  const endX =
    (forward ? targetRect.left : targetRect.right) - containerRect.left;
  const endY = clampedEndY - containerRect.top;

  const spanX = Math.abs(endX - startX);
  if (spanX < 8) return null;

  const dir = forward ? 1 : -1;
  const dx = Math.max(36, Math.min(180, spanX * 0.48));
  const path = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${(startX + dir * dx).toFixed(1)} ${startY.toFixed(1)}, ${(endX - dir * dx).toFixed(1)} ${endY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;

  return { endX, endY, path, startX, startY };
}

export function buildConfidenceHistogram(
  fields: readonly TemplateFieldProvenance[],
  confirmedKeys: ReadonlySet<string>,
  barCount = 10
): readonly ConfidenceHistogramBar[] {
  if (fields.length === 0) return [];
  const count = Math.max(1, barCount);
  const bars: ConfidenceHistogramBar[] = [];

  for (let index = 0; index < count; index += 1) {
    const fieldIndex = Math.min(
      fields.length - 1,
      Math.floor((index * fields.length) / count)
    );
    const field = fields[fieldIndex];
    const confirmed = confirmedKeys.has(field.fieldKey);
    const pendingCheck = !confirmed && needsProvenanceReview(field);
    const confidence = Math.max(0, Math.min(100, Math.round(field.confidence)));

    bars.push({
      confidence,
      fieldKey: field.fieldKey,
      heightPct: Math.max(28, confidence),
      id: `${field.fieldKey}-${index}`,
      label: field.label ?? formatVariableLabel(field.fieldKey),
      needsCheck: pendingCheck,
      tone: confirmed ? 'verified' : pendingCheck ? 'amber' : field.tone,
    });
  }

  return bars;
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

export function extractTemplateProvenanceFromText(
  sourceText: string,
  schema: TemplateSchemaSummary,
  fileName = 'pasted-source.txt'
): TemplateSourceExtraction {
  const spans: TemplateSourceSpan[] = [];
  const fields: TemplateFieldProvenance[] = [];
  const repeatSchemas = schema.repeats;
  const topVariables = schema.variables.filter(
    (v) => !repeatSchemas.some((r) => v === r.key || v.startsWith(`${r.as}.`))
  );

  for (const variable of topVariables) {
    const label = formatVariableLabel(variable);
    const aliases = [label, variable, variable.replaceAll('_', ' ')];
    let matchedValue: string | null = null;
    let matchedStart = -1;
    let matchedEnd = -1;

    for (const alias of aliases) {
      const pattern = new RegExp(
        `(?:^|\\n)\\s*${escapeRegExp(alias)}\\s*[:=-]\\s*([^\\n]+)`,
        'iu'
      );
      const match = pattern.exec(sourceText);
      if (match?.[1]) {
        const value = match[1].trim();
        const valueOffset = match.index + match[0].lastIndexOf(value);
        matchedValue = value;
        matchedStart = valueOffset;
        matchedEnd = valueOffset + value.length;
        break;
      }
    }

    if (matchedValue !== null && matchedStart >= 0) {
      const isDateOrTerm = /date|term|due|jurisdiction|allergy|pet/iu.test(
        variable
      );
      const tone: TemplateExtractionSectionTone = isDateOrTerm
        ? 'teal'
        : 'blue';
      const spanId = `span-${variable}`;
      spans.push({
        end: matchedEnd,
        fieldKey: variable,
        id: spanId,
        label,
        quote: matchedValue,
        section: isDateOrTerm ? 'Terms' : 'Header',
        start: matchedStart,
        tone,
      });
      fields.push({
        confidence: 96,
        fieldKey: variable,
        label,
        section: isDateOrTerm ? 'Terms' : 'Header',
        spanId,
        tone,
        value: matchedValue,
      });
      continue;
    }

    if (variable === 'jurisdiction') {
      const euMatch = /\b(GmbH|GDPR|EU|Munich|Berlin|Paris|Amsterdam)\b/iu.exec(
        sourceText
      );
      if (euMatch) {
        const spanId = `span-${variable}`;
        spans.push({
          end: euMatch.index + euMatch[0].length,
          fieldKey: variable,
          id: spanId,
          label,
          quote: euMatch[0],
          section: 'Terms',
          start: euMatch.index,
          tone: 'amber',
        });
        fields.push({
          confidence: 72,
          fieldKey: variable,
          inferred: true,
          label,
          rationale: `Not printed explicitly. Inferred EU jurisdiction from "${euMatch[0]}".`,
          section: 'Terms',
          spanId,
          tone: 'amber',
          value: 'EU',
        });
      }
      continue;
    }

    if (variable === 'has_pets') {
      const petMatch = /\b(cat|dog|pet|pets)\b/iu.exec(sourceText);
      if (petMatch) {
        const spanId = `span-${variable}`;
        spans.push({
          end: petMatch.index + petMatch[0].length,
          fieldKey: variable,
          id: spanId,
          label,
          quote: petMatch[0],
          section: 'Terms',
          start: petMatch.index,
          tone: 'amber',
        });
        fields.push({
          confidence: 74,
          fieldKey: variable,
          inferred: true,
          label,
          rationale: `Not a checkbox in source. Inferred Yes from "${petMatch[0]}".`,
          section: 'Terms',
          spanId,
          tone: 'amber',
          value: 'Yes',
        });
      }
      continue;
    }

    if (variable === 'allergy_status') {
      const allergyMatch = /\b(allergy|hives|rash|penicillin|sulfa)\b/iu.exec(
        sourceText
      );
      if (allergyMatch) {
        const spanId = `span-${variable}`;
        spans.push({
          end: allergyMatch.index + allergyMatch[0].length,
          fieldKey: variable,
          id: spanId,
          label,
          quote: allergyMatch[0],
          section: 'Terms',
          start: allergyMatch.index,
          tone: 'amber',
        });
        fields.push({
          confidence: 70,
          fieldKey: variable,
          inferred: true,
          label,
          rationale: `Inferred Positive allergy alert from "${allergyMatch[0]}".`,
          section: 'Terms',
          spanId,
          tone: 'amber',
          value: 'Positive',
        });
      }
      continue;
    }

    if (/date/iu.test(variable)) {
      const isoDate = /\b(20\d{2}-\d{2}-\d{2})\b/u.exec(sourceText);
      if (isoDate?.[1]) {
        const spanId = `span-${variable}`;
        spans.push({
          end: isoDate.index + isoDate[1].length,
          fieldKey: variable,
          id: spanId,
          label,
          quote: isoDate[1],
          section: 'Terms',
          start: isoDate.index,
          tone: 'amber',
        });
        fields.push({
          confidence: 68,
          fieldKey: variable,
          inferred: true,
          label,
          rationale: `Unlabeled date in document. Verify ${isoDate[1]} is the ${label.toLowerCase()}.`,
          section: 'Terms',
          spanId,
          tone: 'amber',
          value: isoDate[1],
        });
      }
    }
  }

  for (const repeat of repeatSchemas) {
    const itemCols =
      repeat.itemVariables.length > 0
        ? repeat.itemVariables
        : ['description', 'price'];
    const lineItemRegex =
      /^(?:[-*•]|\d+\.)\s+([^|\n—–]+?)\s*(?:\||—|–|\s-\s)\s*([^\n]+)$/gmu;
    let rowIndex = 0;
    let match = lineItemRegex.exec(sourceText);
    while (match && rowIndex < 8) {
      const first = match[1]?.trim() ?? '';
      const second = match[2]?.trim() ?? '';
      if (first && second) {
        const fieldKey = `${repeat.key}.${rowIndex}`;
        const spanId = `span-${repeat.key}-${rowIndex}`;
        const rowObj: Record<string, string> = {};
        rowObj[itemCols[0]] = first;
        if (itemCols[1]) rowObj[itemCols[1]] = second;
        spans.push({
          end: match.index + match[0].length,
          fieldKey,
          id: spanId,
          label: `${formatVariableLabel(repeat.key)} #${rowIndex + 1}`,
          quote: match[0],
          section: formatVariableLabel(repeat.key),
          start: match.index,
          tone: 'purple',
        });
        fields.push({
          confidence: 95,
          fieldKey,
          label: `${formatVariableLabel(repeat.key)} #${rowIndex + 1}`,
          section: formatVariableLabel(repeat.key),
          spanId,
          tone: 'purple',
          value: rowObj,
        });
        rowIndex += 1;
      }
      match = lineItemRegex.exec(sourceText);
    }
  }

  return {
    fields,
    fileName,
    receipt: {
      cost: '$0.0000',
      latency: '4 ms',
      model: 'Local schema parser',
    },
    sourceText,
    spans,
  };
}

function applyExtractionToData(
  current: Readonly<Record<string, unknown>>,
  extraction: TemplateSourceExtraction,
  repeatKeys: ReadonlySet<string>
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current };
  const repeatBuckets = new Map<string, Array<Record<string, unknown>>>();

  for (const field of extraction.fields) {
    const dotIndex = field.fieldKey.indexOf('.');
    if (dotIndex > 0) {
      const parentKey = field.fieldKey.slice(0, dotIndex);
      const index = Number(field.fieldKey.slice(dotIndex + 1));
      if (
        repeatKeys.has(parentKey) &&
        Number.isInteger(index) &&
        index >= 0 &&
        field.value &&
        typeof field.value === 'object' &&
        !Array.isArray(field.value)
      ) {
        const existing = repeatBuckets.get(parentKey) ?? [];
        existing[index] = { ...(field.value as Record<string, unknown>) };
        repeatBuckets.set(parentKey, existing);
        continue;
      }
    }
    next[field.fieldKey] = field.value;
  }

  for (const [key, rows] of repeatBuckets.entries()) {
    next[key] = rows.filter(Boolean);
  }

  return next;
}

export type TemplateIntakeViewProps = Readonly<{
  initialData?: Readonly<Record<string, unknown>>;
  initialExtraction?: TemplateSourceExtraction;
  onSubmitted?: (
    result: Readonly<{
      answers: ReturnType<typeof readFieldAnswers>;
      document: EditorDocumentValue;
      pending: readonly string[];
    }>
  ) => void;
  plugins?: readonly PluginReference[];
  template: TemplateDocumentInput;
}>;

const loadReactServer = () => import('react-dom/server');

/**
 * Schema-derived Q&A intake form, optional source-document provenance review
 * with cross-pane curved Bezier tethers, and live-compiled agreement preview.
 * Reads variables, repeating line-item rows, and signer fields directly from
 * the frozen template and compiles live into `<EditorStatic />` with zero
 * mutation of the source template.
 */
export function TemplateIntakeView({
  initialData,
  initialExtraction,
  onSubmitted,
  plugins = DEFAULT_STATIC_PLUGINS,
  template,
}: TemplateIntakeViewProps) {
  const cleanTemplate = React.useMemo(
    () => stripFieldAnswers(template),
    [template]
  );
  const schema = React.useMemo(
    () => extractTemplateSchema(cleanTemplate),
    [cleanTemplate]
  );
  const repeatSchemas = schema.repeats;
  const repeatKeySet = React.useMemo(
    () => new Set(repeatSchemas.map((r) => r.key)),
    [repeatSchemas]
  );
  const topVariables = React.useMemo(
    () =>
      schema.variables.filter(
        (v) =>
          !repeatSchemas.some((r) => v === r.key || v.startsWith(`${r.as}.`))
      ),
    [repeatSchemas, schema.variables]
  );

  const [data, setData] = React.useState<Record<string, unknown>>(() => {
    const base = { ...initialData };
    return initialExtraction
      ? applyExtractionToData(
          base,
          initialExtraction,
          new Set(schema.repeats.map((r) => r.key))
        )
      : base;
  });
  const [roleValues, setRoleValues] = React.useState<
    Record<string, Record<string, FieldValue>>
  >({});
  const [submitState, setSubmitState] = React.useState<
    | null
    | {
        answers: ReturnType<typeof readFieldAnswers>;
        ok: true;
        pending: readonly string[];
      }
    | { ok: false; refusals: readonly FieldRefusal[] }
  >(null);
  const [exportedHtml, setExportedHtml] = React.useState<string | null>(null);

  const [extraction, setExtraction] =
    React.useState<TemplateSourceExtraction | null>(
      () => initialExtraction ?? null
    );
  const [sourcePanelOpen, setSourcePanelOpen] = React.useState(
    () => initialExtraction !== undefined
  );
  const [editingSource, setEditingSource] = React.useState(false);
  const [sourceDraft, setSourceDraft] = React.useState(
    () => initialExtraction?.sourceText ?? ''
  );
  const [sourceFileNameDraft, setSourceFileNameDraft] = React.useState(
    () => initialExtraction?.fileName ?? 'pasted-source.txt'
  );
  const [activeViewTab, setActiveViewTab] =
    React.useState<IntakeViewTab>('fields');
  const [confirmedKeys, setConfirmedKeys] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [hoveredFieldKey, setHoveredFieldKey] = React.useState<string | null>(
    null
  );
  const [pinnedFieldKey, setPinnedFieldKey] = React.useState<string | null>(
    null
  );
  const [acceptState, setAcceptState] = React.useState<
    'accepted' | 'accepting' | 'idle'
  >('idle');
  const [streamStep, setStreamStep] = React.useState<number | null>(null);
  const [tetherGeometry, setTetherGeometry] =
    React.useState<ProvenanceBezierGeometry | null>(null);

  const splitContainerRef = React.useRef<HTMLDivElement | null>(null);
  const sourcePaneRef = React.useRef<HTMLDivElement | null>(null);
  const targetPaneRef = React.useRef<HTMLDivElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const acceptTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const streamTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(
    null
  );

  React.useEffect(
    () => () => {
      if (acceptTimerRef.current) clearTimeout(acceptTimerRef.current);
      if (streamTimerRef.current) clearInterval(streamTimerRef.current);
    },
    []
  );

  const provenanceByKey = React.useMemo(() => {
    const map = new Map<string, TemplateFieldProvenance>();
    if (!extraction) return map;
    for (const field of extraction.fields) {
      map.set(field.fieldKey, field);
    }
    return map;
  }, [extraction]);

  const spanByFieldKey = React.useMemo(() => {
    const map = new Map<string, TemplateSourceSpan>();
    if (!extraction) return map;
    for (const entry of extraction.spans) {
      if (!map.has(entry.fieldKey)) map.set(entry.fieldKey, entry);
    }
    return map;
  }, [extraction]);

  const sourceSegments = React.useMemo(
    () =>
      extraction
        ? resolveSourceSegments(extraction.sourceText, extraction.spans)
        : [],
    [extraction]
  );

  const visibleSpanIds = React.useMemo(() => {
    if (!extraction) return new Set<string>();
    if (streamStep === null) {
      return new Set(extraction.spans.map((entry) => entry.id));
    }
    return new Set(
      extraction.spans.slice(0, streamStep).map((entry) => entry.id)
    );
  }, [extraction, streamStep]);

  const needsCheckFields = React.useMemo(() => {
    if (!extraction) return [];
    return extraction.fields.filter(
      (field) =>
        needsProvenanceReview(field) && !confirmedKeys.has(field.fieldKey)
    );
  }, [confirmedKeys, extraction]);

  const averageConfidence = React.useMemo(() => {
    if (!extraction || extraction.fields.length === 0) return 0;
    const total = extraction.fields.reduce(
      (sum, field) => sum + Math.max(0, Math.min(100, field.confidence)),
      0
    );
    return Math.round(total / extraction.fields.length);
  }, [extraction]);

  const histogramBars = React.useMemo(
    () =>
      extraction
        ? buildConfidenceHistogram(extraction.fields, confirmedKeys, 10)
        : [],
    [confirmedKeys, extraction]
  );

  const sectionLegend = React.useMemo(() => {
    if (!extraction) return [];
    const seen = new Map<string, TemplateExtractionSectionTone>();
    for (const entry of extraction.spans) {
      if (!seen.has(entry.section)) seen.set(entry.section, entry.tone);
    }
    return [...seen.entries()].map(([section, tone]) => ({ section, tone }));
  }, [extraction]);

  const activeFieldKey = hoveredFieldKey ?? pinnedFieldKey;
  const activeProvenance = activeFieldKey
    ? (provenanceByKey.get(activeFieldKey) ?? null)
    : null;
  const activeSpan = activeFieldKey
    ? (spanByFieldKey.get(activeFieldKey) ?? null)
    : null;
  const activeStroke = activeProvenance
    ? confirmedKeys.has(activeProvenance.fieldKey)
      ? VERIFIED_STROKE
      : SECTION_TONE_STYLES[activeProvenance.tone].stroke
    : activeSpan
      ? SECTION_TONE_STYLES[activeSpan.tone].stroke
      : VERIFIED_STROKE;

  const measureTether = React.useCallback(() => {
    const container = splitContainerRef.current;
    const sourcePane = sourcePaneRef.current;
    const targetPane = targetPaneRef.current;
    if (
      !container ||
      !sourcePane ||
      !targetPane ||
      !activeFieldKey ||
      !activeSpan ||
      editingSource ||
      activeViewTab === 'schema' ||
      !visibleSpanIds.has(activeSpan.id)
    ) {
      setTetherGeometry(null);
      return;
    }

    const sourceEl = sourcePane.querySelector<HTMLElement>(
      `[data-provenance-span="${CSS.escape(activeSpan.id)}"]`
    );
    const targetEl = targetPane.querySelector<HTMLElement>(
      `[data-provenance-target="${CSS.escape(activeFieldKey)}"]`
    );
    if (!sourceEl || !targetEl) {
      setTetherGeometry(null);
      return;
    }

    const next = computeProvenanceBezier(
      sourceEl.getBoundingClientRect(),
      targetEl.getBoundingClientRect(),
      container.getBoundingClientRect(),
      sourcePane.getBoundingClientRect(),
      targetPane.getBoundingClientRect()
    );
    setTetherGeometry(next);
  }, [
    activeFieldKey,
    activeSpan,
    activeViewTab,
    editingSource,
    visibleSpanIds,
  ]);

  React.useLayoutEffect(() => {
    measureTether();
    const frame = requestAnimationFrame(measureTether);
    return () => cancelAnimationFrame(frame);
  }, [measureTether, data, confirmedKeys, streamStep]);

  React.useEffect(() => {
    if (!sourcePanelOpen || !extraction) return undefined;
    const container = splitContainerRef.current;
    const sourcePane = sourcePaneRef.current;
    const targetPane = targetPaneRef.current;

    let rafId = 0;
    const schedule = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measureTether);
    };

    const stopResize = observeResize(
      [container, sourcePane, targetPane],
      schedule
    );
    sourcePane?.addEventListener('scroll', schedule, { passive: true });
    targetPane?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });

    return () => {
      cancelAnimationFrame(rafId);
      stopResize();
      sourcePane?.removeEventListener('scroll', schedule);
      targetPane?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [extraction, measureTether, sourcePanelOpen]);

  const startStreamingReplay = React.useCallback((totalSpans: number) => {
    if (streamTimerRef.current) {
      clearInterval(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    if (totalSpans <= 0 || prefersReducedMotion()) {
      setStreamStep(null);
      return;
    }
    setStreamStep(0);
    let current = 0;
    streamTimerRef.current = setInterval(() => {
      current += 1;
      if (current >= totalSpans) {
        if (streamTimerRef.current) clearInterval(streamTimerRef.current);
        streamTimerRef.current = null;
        setStreamStep(null);
      } else {
        setStreamStep(current);
      }
    }, 140);
  }, []);

  const commitExtraction = React.useCallback(
    (nextExtraction: TemplateSourceExtraction, animate: boolean) => {
      setExtraction(nextExtraction);
      setSourceDraft(nextExtraction.sourceText);
      setSourceFileNameDraft(nextExtraction.fileName);
      setEditingSource(false);
      setSourcePanelOpen(true);
      setConfirmedKeys(new Set());
      setPinnedFieldKey(null);
      setHoveredFieldKey(null);
      setAcceptState('idle');
      setSubmitState(null);
      setData((prev) =>
        applyExtractionToData(prev, nextExtraction, repeatKeySet)
      );
      if (animate) {
        startStreamingReplay(nextExtraction.spans.length);
      } else {
        setStreamStep(null);
      }
    },
    [repeatKeySet, startStreamingReplay]
  );

  const handleConfirmField = (fieldKey: string) => {
    setConfirmedKeys((prev) => {
      const next = new Set(prev);
      next.add(fieldKey);
      return next;
    });
    if (pinnedFieldKey === fieldKey) {
      setPinnedFieldKey(null);
    }
    setAcceptState('idle');
  };

  const handleReviewNextField = () => {
    const nextField = needsCheckFields[0];
    if (!nextField) return;
    setActiveViewTab('fields');
    setEditingSource(false);
    setPinnedFieldKey(nextField.fieldKey);
    requestAnimationFrame(() => {
      const behavior: ScrollBehavior = prefersReducedMotion()
        ? 'auto'
        : 'smooth';
      const targetEl = targetPaneRef.current?.querySelector<HTMLElement>(
        `[data-provenance-target="${CSS.escape(nextField.fieldKey)}"]`
      );
      targetEl?.scrollIntoView({ behavior, block: 'nearest' });
      const focusable = targetEl?.querySelector<HTMLElement>(
        'input, select, button'
      );
      focusable?.focus();
      const matchedSpan = spanByFieldKey.get(nextField.fieldKey);
      if (matchedSpan) {
        const spanEl = sourcePaneRef.current?.querySelector<HTMLElement>(
          `[data-provenance-span="${CSS.escape(matchedSpan.id)}"]`
        );
        spanEl?.scrollIntoView({ behavior, block: 'nearest' });
      }
      measureTether();
    });
  };

  const handleAcceptAll = () => {
    if (!extraction || acceptState === 'accepting') return;
    if (acceptTimerRef.current) {
      clearTimeout(acceptTimerRef.current);
      acceptTimerRef.current = null;
    }
    const finalize = () => {
      setConfirmedKeys(new Set(extraction.fields.map((f) => f.fieldKey)));
      setData((prev) => applyExtractionToData(prev, extraction, repeatKeySet));
      setPinnedFieldKey(null);
      setAcceptState('accepted');
      setSubmitState(null);
    };
    if (prefersReducedMotion()) {
      finalize();
      return;
    }
    setAcceptState('accepting');
    acceptTimerRef.current = setTimeout(() => {
      acceptTimerRef.current = null;
      finalize();
    }, 220);
  };

  const handleSourceFileUpload = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const text = await file.text();
    const parsed = extractTemplateProvenanceFromText(text, schema, file.name);
    commitExtraction(parsed, true);
  };

  const handleParseDraftSource = () => {
    const trimmed = sourceDraft.trim();
    if (!trimmed) return;
    const parsed = extractTemplateProvenanceFromText(
      trimmed,
      schema,
      sourceFileNameDraft.trim() || 'pasted-source.txt'
    );
    commitExtraction(parsed, true);
  };

  const markFieldHumanVerified = (fieldKey: string) => {
    if (!provenanceByKey.has(fieldKey)) return;
    setConfirmedKeys((prev) => {
      if (prev.has(fieldKey)) return prev;
      const next = new Set(prev);
      next.add(fieldKey);
      return next;
    });
    setAcceptState('idle');
  };

  const compiled = React.useMemo(
    () =>
      compileTemplate(cleanTemplate, {
        data,
        missingPolicy: 'blank',
        prefillRole: 'app',
      }),
    [cleanTemplate, data]
  );

  const compiledFields = React.useMemo(
    () =>
      compiled.ok ? readFields(compiled.document as EditorDocumentValue) : [],
    [compiled]
  );

  const signerRoles = React.useMemo(() => {
    const roles = new Set<string>();
    for (const entry of compiledFields) {
      if (entry.node.role !== 'app') roles.add(entry.node.role);
    }
    return [...roles];
  }, [compiledFields]);

  const activeFieldIdsByRole = React.useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const entry of compiledFields) {
      let set = map.get(entry.node.role);
      if (!set) {
        set = new Set();
        map.set(entry.node.role, set);
      }
      set.add(entry.node.fieldId);
    }
    return map;
  }, [compiledFields]);

  const filterRoleValues = React.useCallback(
    (role: string): Record<string, FieldValue> => {
      const raw = roleValues[role];
      const allowed = activeFieldIdsByRole.get(role);
      if (!raw || !allowed) return {};
      const next: Record<string, FieldValue> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (allowed.has(k)) next[k] = v;
      }
      return next;
    },
    [activeFieldIdsByRole, roleValues]
  );

  const applyPartialPreviewValues = React.useCallback(
    (
      baseDoc: EditorDocumentValue,
      submissions: readonly FieldSubmission[]
    ): EditorDocumentValue => {
      const valueByRoleAndField = new Map<string, FieldValue>();
      for (const sub of submissions) {
        for (const [fieldId, val] of Object.entries(sub.values)) {
          if (val !== undefined) {
            valueByRoleAndField.set(`${sub.role}\0${fieldId}`, val);
          }
        }
      }
      if (valueByRoleAndField.size === 0) return baseDoc;
      const patchNode = (node: unknown): unknown => {
        if (!node || typeof node !== 'object') return node;
        if (Array.isArray(node)) return node.map(patchNode);
        const rec = node as Record<string, unknown>;
        const patched: Record<string, unknown> = { ...rec };
        if (
          rec.type === 'field' &&
          typeof rec.fieldId === 'string' &&
          typeof rec.role === 'string'
        ) {
          const val = valueByRoleAndField.get(`${rec.role}\0${rec.fieldId}`);
          if (val !== undefined) {
            patched.value = val;
          }
        }
        if (Array.isArray(rec.children)) {
          patched.children = rec.children.map(patchNode);
        }
        return patched;
      };
      return {
        ...baseDoc,
        children: baseDoc.children.map(
          patchNode
        ) as EditorDocumentValue['children'],
        ...(baseDoc.roots
          ? {
              roots: Object.fromEntries(
                Object.entries(baseDoc.roots).map(([k, v]) => [
                  k,
                  Array.isArray(v) ? v.map(patchNode) : v,
                ])
              ) as EditorDocumentValue['roots'],
            }
          : {}),
      };
    },
    []
  );

  const previewResult = React.useMemo(() => {
    if (!compiled.ok) return null;
    const submissions: FieldSubmission[] = [];
    if (Object.keys(compiled.prefillSubmission.values).length > 0) {
      submissions.push(compiled.prefillSubmission);
    }
    for (const role of signerRoles) {
      const values = filterRoleValues(role);
      if (Object.keys(values).length > 0) {
        submissions.push({ role, values });
      }
    }
    const applied = applyFieldValues(
      compiled.document as EditorDocumentValue,
      submissions
    );
    const doc = applied.ok
      ? applied.document
      : applyPartialPreviewValues(
          compiled.document as EditorDocumentValue,
          submissions
        );
    return {
      applied,
      editor: createEditor({
        initialValue: doc,
        plugins: [...plugins],
      }),
    };
  }, [
    applyPartialPreviewValues,
    compiled,
    filterRoleValues,
    plugins,
    signerRoles,
  ]);

  const updateDataKey = (key: string, value: unknown) => {
    setData((prev) => ({ ...prev, [key]: value }));
    markFieldHumanVerified(key);
    setSubmitState(null);
  };

  const updateRoleField = (
    role: string,
    fieldId: string,
    value: FieldValue | undefined
  ) => {
    setRoleValues((prev) => {
      const nextRole = { ...prev[role] };
      if (value === undefined) {
        delete nextRole[fieldId];
      } else {
        nextRole[fieldId] = value;
      }
      return {
        ...prev,
        [role]: nextRole,
      };
    });
    setSubmitState(null);
  };

  const handleValidateSubmit = () => {
    if (!compiled.ok) return;
    const submissions: FieldSubmission[] = [];
    if (Object.keys(compiled.prefillSubmission.values).length > 0) {
      submissions.push(compiled.prefillSubmission);
    }
    for (const role of signerRoles) {
      submissions.push({
        role,
        values: filterRoleValues(role),
      });
    }
    const result = applyFieldValues(
      compiled.document as EditorDocumentValue,
      submissions
    );
    if (!result.ok) {
      setSubmitState({ ok: false, refusals: result.refusals });
      return;
    }
    const answers = readFieldAnswers(result.document);
    setSubmitState({ answers, ok: true, pending: result.pending });
    onSubmitted?.({
      answers,
      document: result.document,
      pending: result.pending,
    });
  };

  const handleExportHtml = async () => {
    if (!previewResult) return;
    const doc = previewResult.applied.ok
      ? previewResult.applied.document
      : valueGet(previewResult.editor);
    const { renderToStaticMarkup } = await loadReactServer();
    const res = await renderStaticHtml(doc, {
      plugins: [...plugins],
      renderToStaticMarkup,
    });
    setExportedHtml(res.data);
  };

  const renderFieldsContent = () => (
    <div className="flex flex-col gap-3">
      {topVariables.length > 0 && (
        <div className="flex flex-col gap-2 border-b pb-3">
          <p className="text-xs font-medium text-muted-foreground">
            Agreement Fields
          </p>
          {topVariables.map((variable) => {
            const currentValue = data[variable];
            const displayLabel = formatVariableLabel(variable);
            const provenance = provenanceByKey.get(variable);
            const isConfirmed = confirmedKeys.has(variable);
            const pendingCheck =
              provenance !== undefined &&
              !isConfirmed &&
              needsProvenanceReview(provenance);
            const isActive = activeFieldKey === variable;
            const toneStyle = provenance
              ? SECTION_TONE_STYLES[provenance.tone]
              : null;

            return (
              <div
                className={cn(
                  'flex flex-col gap-1.5 rounded-md border p-2.5 transition-[background-color,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                  pendingCheck
                    ? 'border-amber-500/45 bg-amber-500/[0.06]'
                    : isActive
                      ? 'border-foreground/30 bg-muted/40'
                      : 'border-border/70 bg-background/60 hover:border-foreground/20'
                )}
                data-provenance-state={
                  pendingCheck
                    ? 'needs-check'
                    : isConfirmed
                      ? 'verified'
                      : provenance
                        ? 'extracted'
                        : 'manual'
                }
                data-provenance-target={provenance ? variable : undefined}
                key={variable}
                onBlur={() => {
                  if (pinnedFieldKey === variable) setPinnedFieldKey(null);
                }}
                onFocus={() => {
                  if (provenance) setPinnedFieldKey(variable);
                }}
                onMouseEnter={() => {
                  if (provenance) setHoveredFieldKey(variable);
                }}
                onMouseLeave={() => {
                  setHoveredFieldKey((prev) =>
                    prev === variable ? null : prev
                  );
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {toneStyle && (
                      <span
                        aria-hidden="true"
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          isConfirmed ? 'bg-emerald-500' : toneStyle.dot
                        )}
                      />
                    )}
                    <Label
                      className="truncate text-xs font-medium"
                      htmlFor={`var-${variable}`}
                    >
                      {displayLabel}
                    </Label>
                  </div>

                  {provenance && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isConfirmed ? (
                        <span
                          className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                          data-slot="provenance-verified-badge"
                        >
                          <CheckIcon className="size-3" />
                          Verified
                        </span>
                      ) : (
                        <span
                          className={cn(
                            'rounded-full px-1.5 py-0.5 text-xs font-medium tabular-nums',
                            pendingCheck
                              ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                              : 'text-muted-foreground'
                          )}
                          data-slot="provenance-confidence"
                        >
                          {Math.round(provenance.confidence)}%
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {typeof currentValue === 'boolean' ? (
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      aria-label={variable}
                      checked={currentValue}
                      onChange={(event) =>
                        updateDataKey(variable, event.target.checked)
                      }
                      type="checkbox"
                    />
                    <span>{displayLabel}</span>
                  </label>
                ) : variable === 'jurisdiction' ? (
                  <select
                    aria-label={variable}
                    className="h-8 rounded-md border bg-background px-2 text-xs"
                    id={`var-${variable}`}
                    onChange={(event) =>
                      updateDataKey(variable, event.target.value)
                    }
                    value={
                      typeof currentValue === 'string' ? currentValue : 'US'
                    }
                  >
                    <option value="EU">EU Customers (GDPR Addendum)</option>
                    <option value="US">Standard Terms (Delaware Law)</option>
                  </select>
                ) : (
                  <Input
                    aria-label={variable}
                    className="h-8 text-xs"
                    id={`var-${variable}`}
                    onChange={(event) =>
                      updateDataKey(variable, event.target.value)
                    }
                    value={
                      typeof currentValue === 'string' ||
                      typeof currentValue === 'number'
                        ? String(currentValue)
                        : ''
                    }
                  />
                )}

                {pendingCheck && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    {provenance.rationale && (
                      <p className="min-w-0 flex-1 text-xs leading-snug text-amber-900/85 dark:text-amber-200/85">
                        {provenance.rationale}
                      </p>
                    )}
                    <button
                      aria-label={`Looks right for ${displayLabel}`}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-amber-500/45 bg-background px-2.5 py-0.5 text-xs font-medium text-amber-900 transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:border-emerald-500/50 hover:bg-emerald-500/10 hover:text-emerald-800 active:scale-[0.97] motion-reduce:transition-none dark:text-amber-200 dark:hover:text-emerald-200"
                      data-action="confirm-provenance"
                      data-field-key={variable}
                      onClick={() => handleConfirmField(variable)}
                      type="button"
                    >
                      <CheckIcon className="size-3" />
                      Looks right
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {repeatSchemas.map((repeat) => {
        const rows = Array.isArray(data[repeat.key])
          ? (data[repeat.key] as Array<Record<string, unknown>>)
          : [];
        const itemCols =
          repeat.itemVariables.length > 0
            ? repeat.itemVariables
            : ['description', 'price'];

        return (
          <div className="flex flex-col gap-2 border-b pb-3" key={repeat.key}>
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-muted-foreground">
                {formatVariableLabel(repeat.key)} ({rows.length})
              </p>
              <Button
                className="h-7 px-2 text-xs"
                onClick={() => {
                  const blankRow: Record<string, unknown> = {};
                  for (const col of itemCols) blankRow[col] = '';
                  updateDataKey(repeat.key, [...rows, blankRow]);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <PlusIcon className="mr-1 size-3" />
                Add row
              </Button>
            </div>
            {rows.map((row, rowIndex) => {
              const rowKey = `${repeat.key}.${rowIndex}`;
              const rowProvenance = provenanceByKey.get(rowKey);
              const rowConfirmed = confirmedKeys.has(rowKey);
              const rowPendingCheck =
                rowProvenance !== undefined &&
                !rowConfirmed &&
                needsProvenanceReview(rowProvenance);
              const rowActive = activeFieldKey === rowKey;
              const rowToneStyle = rowProvenance
                ? SECTION_TONE_STYLES[rowProvenance.tone]
                : null;

              return (
                <div
                  className={cn(
                    'flex flex-col gap-1.5 rounded-md border p-2 transition-[background-color,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                    rowPendingCheck
                      ? 'border-amber-500/45 bg-amber-500/[0.06]'
                      : rowActive
                        ? 'border-foreground/30 bg-muted/40'
                        : 'border-border/70 bg-background/60 hover:border-foreground/20'
                  )}
                  data-provenance-target={rowProvenance ? rowKey : undefined}
                  key={`${repeat.key}-${rowIndex}`}
                  onFocus={() => {
                    if (rowProvenance) setPinnedFieldKey(rowKey);
                  }}
                  onMouseEnter={() => {
                    if (rowProvenance) setHoveredFieldKey(rowKey);
                  }}
                  onMouseLeave={() => {
                    setHoveredFieldKey((prev) =>
                      prev === rowKey ? null : prev
                    );
                  }}
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      {rowToneStyle && (
                        <span
                          aria-hidden="true"
                          className={cn(
                            'size-2 rounded-full',
                            rowConfirmed ? 'bg-emerald-500' : rowToneStyle.dot
                          )}
                        />
                      )}
                      Row {rowIndex + 1}
                    </span>
                    <div className="flex items-center gap-2">
                      {rowProvenance && (
                        <span className="text-xs tabular-nums">
                          {rowConfirmed
                            ? 'Verified'
                            : `${Math.round(rowProvenance.confidence)}%`}
                        </span>
                      )}
                      <button
                        aria-label={`Remove ${repeat.key} row ${rowIndex + 1}`}
                        className="text-destructive hover:underline"
                        onClick={() =>
                          updateDataKey(
                            repeat.key,
                            rows.filter((_, idx) => idx !== rowIndex)
                          )
                        }
                        type="button"
                      >
                        <Trash2Icon className="size-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {itemCols.map((col) => (
                      <Input
                        aria-label={`${repeat.key} row ${rowIndex + 1} ${col}`}
                        className="h-8 text-xs"
                        key={col}
                        onChange={(event) => {
                          const nextRows = rows.map((entry, idx) =>
                            idx === rowIndex
                              ? { ...entry, [col]: event.target.value }
                              : entry
                          );
                          updateDataKey(repeat.key, nextRows);
                          markFieldHumanVerified(rowKey);
                        }}
                        placeholder={col}
                        value={
                          typeof row?.[col] === 'string' ||
                          typeof row?.[col] === 'number'
                            ? String(row[col])
                            : ''
                        }
                      />
                    ))}
                  </div>
                  {rowPendingCheck && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      {rowProvenance.rationale && (
                        <p className="min-w-0 flex-1 text-xs leading-snug text-amber-900/85 dark:text-amber-200/85">
                          {rowProvenance.rationale}
                        </p>
                      )}
                      <button
                        aria-label={`Looks right for ${repeat.key} row ${rowIndex + 1}`}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-amber-500/45 bg-background px-2.5 py-0.5 text-xs font-medium text-amber-900 transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:border-emerald-500/50 hover:bg-emerald-500/10 hover:text-emerald-800 active:scale-[0.97] motion-reduce:transition-none dark:text-amber-200"
                        data-action="confirm-provenance"
                        data-field-key={rowKey}
                        onClick={() => handleConfirmField(rowKey)}
                        type="button"
                      >
                        <CheckIcon className="size-3" />
                        Looks right
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}

      {signerRoles.map((role) => {
        const roleFields = compiledFields.filter(
          (entry) => entry.node.role === role
        );
        return (
          <div className="flex flex-col gap-2 border-b pb-3" key={role}>
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Role: {role}
            </p>
            {roleFields.map(({ fieldId, node }) => {
              const current = roleValues[role]?.[fieldId];
              if (node.kind === 'signature') {
                return (
                  <SignaturePadInput
                    id={`sig-${fieldId}`}
                    key={fieldId}
                    label={node.label}
                    onChange={(val) => updateRoleField(role, fieldId, val)}
                    value={typeof current === 'string' ? current : ''}
                  />
                );
              }
              if (node.kind === 'checkbox') {
                return (
                  <label
                    className="flex items-center gap-2 text-xs"
                    key={fieldId}
                  >
                    <input
                      checked={current === true}
                      onChange={(event) =>
                        updateRoleField(role, fieldId, event.target.checked)
                      }
                      type="checkbox"
                    />
                    <span>{node.label}</span>
                  </label>
                );
              }
              if (node.kind === 'choice') {
                const options = node.options ?? [];
                return (
                  <div className="flex flex-col gap-1" key={fieldId}>
                    <Label className="text-xs" htmlFor={`f-${fieldId}`}>
                      {node.label}
                    </Label>
                    <select
                      className="h-9 rounded-md border bg-background px-2 text-sm"
                      id={`f-${fieldId}`}
                      onChange={(event) =>
                        updateRoleField(
                          role,
                          fieldId,
                          event.target.value === ''
                            ? undefined
                            : event.target.value
                        )
                      }
                      value={typeof current === 'string' ? current : ''}
                    >
                      <option value="">Select…</option>
                      {options.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              }
              if (node.kind === 'multiple') {
                const options = node.options ?? [];
                const selected = Array.isArray(current) ? current : [];
                return (
                  <fieldset className="flex flex-col gap-1.5" key={fieldId}>
                    <legend className="text-xs font-medium">
                      {node.label}
                    </legend>
                    {options.map((opt) => {
                      const checked = selected.includes(opt.value);
                      return (
                        <label
                          className="flex items-center gap-2 text-xs"
                          key={opt.value}
                        >
                          <input
                            checked={checked}
                            onChange={(event) => {
                              const next = event.target.checked
                                ? [...selected, opt.value]
                                : selected.filter((v) => v !== opt.value);
                              updateRoleField(role, fieldId, next);
                            }}
                            type="checkbox"
                          />
                          <span>{opt.label}</span>
                        </label>
                      );
                    })}
                  </fieldset>
                );
              }
              if (node.kind === 'number') {
                return (
                  <div className="flex flex-col gap-1" key={fieldId}>
                    <Label className="text-xs" htmlFor={`f-${fieldId}`}>
                      {node.label}
                    </Label>
                    <Input
                      id={`f-${fieldId}`}
                      onChange={(event) => {
                        if (event.target.value === '') {
                          updateRoleField(role, fieldId, undefined);
                          return;
                        }
                        const num = Number(event.target.value);
                        if (Number.isFinite(num) && !Object.is(num, -0)) {
                          updateRoleField(role, fieldId, num);
                        }
                      }}
                      type="number"
                      value={typeof current === 'number' ? String(current) : ''}
                    />
                  </div>
                );
              }
              return (
                <div className="flex flex-col gap-1" key={fieldId}>
                  <Label className="text-xs" htmlFor={`f-${fieldId}`}>
                    {node.label}
                  </Label>
                  <Input
                    id={`f-${fieldId}`}
                    onChange={(event) => {
                      const raw = event.target.value;
                      updateRoleField(
                        role,
                        fieldId,
                        node.kind === 'date' && raw === '' ? undefined : raw
                      );
                    }}
                    type={node.kind === 'date' ? 'date' : 'text'}
                    value={typeof current === 'string' ? current : ''}
                  />
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );

  const renderJsonContent = () => {
    const jsonEntries = Object.entries(data);

    return (
      <div
        className="rounded-md border bg-background p-3 font-mono text-xs leading-relaxed"
        data-slot="provenance-json-view"
      >
        <div className="text-muted-foreground">{'{'}</div>
        <div className="flex flex-col gap-0.5 pl-3">
          {jsonEntries.map(([key, value], entryIndex) => {
            const isLast = entryIndex === jsonEntries.length - 1;
            if (Array.isArray(value)) {
              return (
                <div className="flex flex-col gap-0.5" key={key}>
                  <div>
                    <span className="text-sky-700 dark:text-sky-300">
                      {JSON.stringify(key)}
                    </span>
                    <span className="text-muted-foreground">: [</span>
                  </div>
                  <div className="flex flex-col gap-0.5 pl-4">
                    {value.map((item, itemIndex) => {
                      const rowKey = `${key}.${itemIndex}`;
                      const provenance = provenanceByKey.get(rowKey);
                      const isConfirmed = confirmedKeys.has(rowKey);
                      const pendingCheck =
                        provenance !== undefined &&
                        !isConfirmed &&
                        needsProvenanceReview(provenance);
                      const isActive = activeFieldKey === rowKey;
                      const toneStyle = provenance
                        ? SECTION_TONE_STYLES[provenance.tone]
                        : null;

                      if (!provenance) {
                        return (
                          <div
                            className="flex items-center justify-between gap-2 rounded px-1.5 py-0.5"
                            data-provenance-json-key={rowKey}
                            key={rowKey}
                          >
                            <span className="min-w-0 truncate">
                              {JSON.stringify(item)}
                              {itemIndex < value.length - 1 ? ',' : ''}
                            </span>
                          </div>
                        );
                      }

                      return (
                        <button
                          className={cn(
                            'flex w-full cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-0.5 text-left transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                            isActive && toneStyle
                              ? toneStyle.jsonHover
                              : 'hover:bg-muted/60'
                          )}
                          data-provenance-json-key={rowKey}
                          data-provenance-target={rowKey}
                          key={rowKey}
                          onBlur={() => {
                            if (pinnedFieldKey === rowKey) {
                              setPinnedFieldKey(null);
                            }
                          }}
                          onClick={() =>
                            setPinnedFieldKey((prev) =>
                              prev === rowKey ? null : rowKey
                            )
                          }
                          onFocus={() => setPinnedFieldKey(rowKey)}
                          onMouseEnter={() => setHoveredFieldKey(rowKey)}
                          onMouseLeave={() => {
                            setHoveredFieldKey((prev) =>
                              prev === rowKey ? null : prev
                            );
                          }}
                          type="button"
                        >
                          <span className="min-w-0 truncate">
                            {JSON.stringify(item)}
                            {itemIndex < value.length - 1 ? ',' : ''}
                          </span>
                          <span
                            className={cn(
                              'shrink-0 rounded-full px-1.5 py-0.2 text-xs tabular-nums',
                              isConfirmed
                                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                : pendingCheck
                                  ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                  : 'text-muted-foreground'
                            )}
                          >
                            {isConfirmed
                              ? '✓'
                              : `${Math.round(provenance.confidence)}%`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="text-muted-foreground">
                    ]{isLast ? '' : ','}
                  </div>
                </div>
              );
            }

            const provenance = provenanceByKey.get(key);
            const isConfirmed = confirmedKeys.has(key);
            const pendingCheck =
              provenance !== undefined &&
              !isConfirmed &&
              needsProvenanceReview(provenance);
            const isActive = activeFieldKey === key;
            const toneStyle = provenance
              ? SECTION_TONE_STYLES[provenance.tone]
              : null;

            if (!provenance) {
              return (
                <div
                  className="flex items-center justify-between gap-2 rounded px-1.5 py-0.5"
                  data-provenance-json-key={key}
                  key={key}
                >
                  <span className="min-w-0 truncate">
                    <span className="text-sky-700 dark:text-sky-300">
                      {JSON.stringify(key)}
                    </span>
                    <span className="text-muted-foreground">: </span>
                    <span className="text-emerald-700 dark:text-emerald-300">
                      {JSON.stringify(value)}
                    </span>
                    {isLast ? '' : ','}
                  </span>
                </div>
              );
            }

            return (
              <button
                className={cn(
                  'flex w-full cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-0.5 text-left transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                  isActive && toneStyle
                    ? toneStyle.jsonHover
                    : 'hover:bg-muted/60'
                )}
                data-provenance-json-key={key}
                data-provenance-target={key}
                key={key}
                onBlur={() => {
                  if (pinnedFieldKey === key) setPinnedFieldKey(null);
                }}
                onClick={() =>
                  setPinnedFieldKey((prev) => (prev === key ? null : key))
                }
                onFocus={() => setPinnedFieldKey(key)}
                onMouseEnter={() => setHoveredFieldKey(key)}
                onMouseLeave={() => {
                  setHoveredFieldKey((prev) => (prev === key ? null : prev));
                }}
                type="button"
              >
                <span className="min-w-0 truncate">
                  <span className="text-sky-700 dark:text-sky-300">
                    {JSON.stringify(key)}
                  </span>
                  <span className="text-muted-foreground">: </span>
                  <span className="text-emerald-700 dark:text-emerald-300">
                    {JSON.stringify(value)}
                  </span>
                  {isLast ? '' : ','}
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded-full px-1.5 py-0.2 text-xs tabular-nums',
                    isConfirmed
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                      : pendingCheck
                        ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                        : 'text-muted-foreground'
                  )}
                >
                  {isConfirmed ? '✓' : `${Math.round(provenance.confidence)}%`}
                </span>
              </button>
            );
          })}
        </div>
        <div className="text-muted-foreground">{'}'}</div>
      </div>
    );
  };

  const renderSchemaContent = () => (
    <div
      className="flex flex-col gap-3 rounded-md border bg-background p-3 text-xs"
      data-slot="provenance-schema-view"
    >
      <div className="flex flex-wrap gap-1.5 text-xs text-muted-foreground">
        <span className="rounded bg-muted px-2 py-0.5">
          {schema.variables.length} variables
        </span>
        <span className="rounded bg-muted px-2 py-0.5">
          {schema.repeats.length} repeat tables
        </span>
        <span className="rounded bg-muted px-2 py-0.5">
          {schema.roles.length} roles
        </span>
        <span className="rounded bg-muted px-2 py-0.5">
          {schema.lockedBlockCount} locked clauses
        </span>
      </div>

      <div className="flex flex-col gap-1">
        <p className="font-medium text-muted-foreground">Variables</p>
        <div className="flex flex-col gap-1 font-mono text-xs">
          {topVariables.map((variable) => {
            const isCondition = schema.conditionVariables.includes(variable);
            return (
              <div
                className="flex items-center justify-between rounded bg-muted/40 px-2 py-1"
                key={variable}
              >
                <span>{variable}</span>
                <span className="text-muted-foreground">
                  {isCondition ? 'condition · string' : 'token · string'}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {repeatSchemas.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="font-medium text-muted-foreground">Repeating Rows</p>
          <div className="flex flex-col gap-1 font-mono text-xs">
            {repeatSchemas.map((repeat) => (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1"
                key={repeat.key}
              >
                <span>
                  {repeat.key}[] as {repeat.as}
                </span>
                <span className="text-muted-foreground">
                  {repeat.itemVariables.join(', ')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {schema.fields.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="font-medium text-muted-foreground">Typed Field Slots</p>
          <div className="flex flex-col gap-1 font-mono text-xs">
            {schema.fields.map((field) => (
              <div
                className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1"
                key={field.fieldId}
              >
                <span className="truncate">{field.label}</span>
                <span className="shrink-0 text-muted-foreground">
                  {field.role} · {field.kind}
                  {field.required ? ' · required' : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  const renderValidationAndPreview = () => (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold">Agreement Preview</h3>
          {compiled.ok && (
            <div className="flex flex-wrap gap-1.5 text-xs text-muted-foreground">
              <span className="rounded bg-muted px-2 py-0.5">
                {compiled.stats.prunedBranches} pruned
              </span>
              <span className="rounded bg-muted px-2 py-0.5">
                {compiled.stats.expandedRows} rows
              </span>
              <span className="rounded bg-muted px-2 py-0.5">
                {compiled.stats.substitutedTokens} merged
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button onClick={handleValidateSubmit} size="sm" type="button">
            <CheckIcon className="mr-1.5 size-4" />
            Validate & Seal Preview
          </Button>
          <Button
            onClick={() => void handleExportHtml()}
            size="sm"
            type="button"
            variant="outline"
          >
            <DownloadIcon className="mr-1.5 size-4" />
            Compile Static HTML
          </Button>
        </div>
      </div>

      {submitState && submitState.ok && (
        <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-2.5 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
            <CheckIcon className="size-4" />
            {submitState.pending.length === 0
              ? 'All roles validated, ready to seal'
              : `Validated, waiting on: ${submitState.pending.join(', ')}`}
          </div>
        </div>
      )}

      {submitState && !submitState.ok && (
        <ul className="flex flex-col gap-1 rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
          {submitState.refusals.map((refusal) => (
            <li
              key={`${refusal.code}:${'fieldId' in refusal ? refusal.fieldId : ''}:${'role' in refusal ? refusal.role : ''}`}
            >
              {refusal.code}
              {'fieldId' in refusal ? `: ${refusal.fieldId}` : ''}
              {'role' in refusal ? ` (${refusal.role})` : ''}
            </li>
          ))}
        </ul>
      )}

      {!compiled.ok ? (
        <ul className="flex flex-col gap-1 text-xs text-destructive">
          {compiled.problems.map((p) => (
            <li key={`${p.code}:${(p.path ?? []).join('.')}:${p.detail}`}>
              {p.code}: {p.detail}
            </li>
          ))}
        </ul>
      ) : (
        previewResult && (
          <div
            className={cn(
              'min-h-[300px] rounded-md border bg-background p-5 text-sm'
            )}
            data-slot="template-agreement-preview"
          >
            <EditorStatic
              className="break-words whitespace-break-spaces"
              editor={previewResult.editor}
            />
          </div>
        )
      )}

      {exportedHtml && (
        <details className="rounded-md border p-2 text-xs">
          <summary className="cursor-pointer font-medium">
            Compiled Static HTML ({exportedHtml.length} chars)
          </summary>
          <pre className="mt-2 max-h-48 overflow-auto font-mono text-xs break-all whitespace-pre-wrap">
            {exportedHtml}
          </pre>
        </details>
      )}
    </div>
  );

  if (!sourcePanelOpen) {
    return (
      <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
        <div className="flex flex-col gap-4 rounded-lg border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Contract Details</h3>
            <div className="flex items-center gap-1.5">
              <Button
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setSourcePanelOpen(true);
                  setEditingSource(true);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <FileTextIcon className="mr-1 size-3.5" />
                Extract source
              </Button>
              <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                {schema.lockedBlockCount} locked clauses
              </span>
            </div>
          </div>

          {renderFieldsContent()}
        </div>

        {renderValidationAndPreview()}
      </div>
    );
  }

  const totalSpans = extraction?.spans.length ?? 0;
  const streamStatusLabel =
    streamStep === null
      ? null
      : streamStep === 0
        ? `Reading the document 0 of ${totalSpans}`
        : `Extracting fields ${streamStep} of ${totalSpans}`;

  return (
    <div className="flex flex-col gap-4" data-slot="template-intake-provenance">
      <input
        accept=".txt,.md,.json,.csv,text/*"
        className="hidden"
        onChange={(event) => void handleSourceFileUpload(event)}
        ref={fileInputRef}
        type="file"
      />

      <div className="overflow-hidden rounded-lg border bg-card">
        <div
          className="relative grid divide-y lg:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)] lg:divide-x lg:divide-y-0"
          data-slot="provenance-split-pane"
          ref={splitContainerRef}
        >
          <div className="flex min-w-0 flex-col bg-muted/15">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-3.5 py-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <MiddleTruncate className="text-xs font-medium text-foreground">
                  {extraction?.fileName ?? sourceFileNameDraft}
                </MiddleTruncate>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  className="h-6 px-2 text-xs"
                  onClick={() => {
                    setEditingSource((prev) => !prev);
                    setHoveredFieldKey(null);
                    setPinnedFieldKey(null);
                  }}
                  size="sm"
                  type="button"
                  variant={editingSource ? 'secondary' : 'ghost'}
                >
                  <PencilLine className="mr-1 size-3" />
                  {editingSource ? 'Preview' : 'Paste'}
                </Button>
                <Button
                  className="h-6 px-2 text-xs"
                  onClick={() => fileInputRef.current?.click()}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <FileUp className="mr-1 size-3" />
                  Upload
                </Button>
                {extraction &&
                  extraction.spans.length > 0 &&
                  !editingSource && (
                    <Button
                      aria-label="Replay extraction highlights"
                      className="h-6 px-2 text-xs"
                      onClick={() =>
                        startStreamingReplay(extraction.spans.length)
                      }
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      <RotateCcw className="mr-1 size-3" />
                      Replay
                    </Button>
                  )}
              </div>
            </div>

            {streamStatusLabel && (
              <div
                className="flex items-center justify-between gap-2 border-b bg-background/80 px-3.5 py-1.5 text-xs text-muted-foreground"
                data-slot="extraction-stream-progress"
              >
                <span>{streamStatusLabel}</span>
                <div className="h-1 w-24 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-foreground/70 transition-[width] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
                    style={{
                      width: `${totalSpans > 0 ? Math.round(((streamStep ?? totalSpans) / totalSpans) * 100) : 100}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div
              className="flex max-h-[430px] flex-1 flex-col gap-3 overflow-auto p-3.5"
              data-slot="provenance-source-pane"
              ref={sourcePaneRef}
            >
              {editingSource || !extraction ? (
                <div className="flex flex-1 flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label
                      className="text-xs text-muted-foreground"
                      htmlFor="source-doc-paste"
                    >
                      Paste a source brief, email, or intake form
                    </Label>
                    <Input
                      aria-label="Source file name"
                      className="h-7 w-44 text-xs"
                      onChange={(event) =>
                        setSourceFileNameDraft(event.target.value)
                      }
                      value={sourceFileNameDraft}
                    />
                  </div>
                  <textarea
                    className="min-h-[240px] w-full flex-1 resize-y rounded-md border bg-background p-3 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    id="source-doc-paste"
                    onChange={(event) => setSourceDraft(event.target.value)}
                    placeholder="Company Name: Acme GmbH&#10;Effective Date: 2026-12-15&#10;- Analytics Platform | $48,000/yr"
                    value={sourceDraft}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      Extracts matching schema fields locally with span
                      provenance.
                    </span>
                    <Button
                      disabled={!sourceDraft.trim()}
                      onClick={handleParseDraftSource}
                      size="sm"
                      type="button"
                    >
                      Extract fields
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="rounded-md border bg-background p-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-foreground/90 shadow-xs">
                    {sourceSegments.map((segment, index) => {
                      if (segment.kind === 'text') {
                        return (
                          <React.Fragment key={`txt-${index}`}>
                            {segment.text}
                          </React.Fragment>
                        );
                      }

                      const { span: sourceSpan } = segment;
                      const isVisible = visibleSpanIds.has(sourceSpan.id);
                      if (!isVisible) {
                        return (
                          <React.Fragment key={sourceSpan.id}>
                            {segment.text}
                          </React.Fragment>
                        );
                      }

                      const isConfirmed = confirmedKeys.has(
                        sourceSpan.fieldKey
                      );
                      const isActive = activeFieldKey === sourceSpan.fieldKey;
                      const toneStyle = SECTION_TONE_STYLES[sourceSpan.tone];

                      return (
                        <button
                          className="font-inherit inline cursor-pointer appearance-none border-0 bg-transparent p-0 text-left text-inherit"
                          data-provenance-field={sourceSpan.fieldKey}
                          data-provenance-span={sourceSpan.id}
                          data-provenance-tone={
                            isConfirmed ? 'verified' : sourceSpan.tone
                          }
                          data-state={isActive ? 'active' : 'idle'}
                          key={sourceSpan.id}
                          onBlur={() => {
                            if (pinnedFieldKey === sourceSpan.fieldKey) {
                              setPinnedFieldKey(null);
                            }
                          }}
                          onClick={() =>
                            setPinnedFieldKey((prev) =>
                              prev === sourceSpan.fieldKey
                                ? null
                                : sourceSpan.fieldKey
                            )
                          }
                          onFocus={() => setPinnedFieldKey(sourceSpan.fieldKey)}
                          onMouseEnter={() =>
                            setHoveredFieldKey(sourceSpan.fieldKey)
                          }
                          onMouseLeave={() =>
                            setHoveredFieldKey((prev) =>
                              prev === sourceSpan.fieldKey ? null : prev
                            )
                          }
                          type="button"
                        >
                          <mark
                            className={cn(
                              'rounded-xs px-1 py-0.25 transition-[background-color,box-shadow,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                              isConfirmed
                                ? isActive
                                  ? 'bg-emerald-500/25 text-emerald-950 ring-2 ring-emerald-500 dark:bg-emerald-500/30 dark:text-emerald-50'
                                  : 'bg-emerald-500/14 text-emerald-950 ring-1 ring-emerald-500/35 dark:bg-emerald-500/20 dark:text-emerald-100'
                                : isActive
                                  ? toneStyle.markActive
                                  : toneStyle.mark
                            )}
                          >
                            {segment.text}
                            <span
                              aria-hidden="true"
                              className={cn(
                                'ml-1 inline-block size-1.5 rounded-full align-middle transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                                isConfirmed ? 'bg-emerald-500' : toneStyle.dot,
                                isActive ? 'scale-125' : 'opacity-75'
                              )}
                              data-provenance-anchor={sourceSpan.id}
                            />
                          </mark>
                        </button>
                      );
                    })}
                  </div>

                  {sectionLegend.length > 0 && (
                    <div className="flex flex-wrap items-center gap-3 px-0.5 text-xs text-muted-foreground">
                      {sectionLegend.map((entry) => (
                        <span
                          className="inline-flex items-center gap-1.5"
                          key={entry.section}
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              'size-2 rounded-full',
                              SECTION_TONE_STYLES[entry.tone].dot
                            )}
                          />
                          {entry.section}
                        </span>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-col bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2">
              <div
                aria-label="Extraction views"
                className="inline-flex items-center gap-0.5 rounded-md bg-muted/60 p-0.5"
                role="tablist"
              >
                {(
                  [
                    { id: 'fields', label: 'Fields' },
                    { id: 'json', label: 'JSON' },
                    { id: 'schema', label: 'Schema' },
                  ] as const
                ).map((tab) => (
                  <button
                    aria-selected={activeViewTab === tab.id}
                    className={cn(
                      'cursor-pointer rounded-xs px-2.5 py-1 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                      activeViewTab === tab.id
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                    key={tab.id}
                    onClick={() => {
                      setActiveViewTab(tab.id);
                      setPinnedFieldKey(null);
                    }}
                    role="tab"
                    type="button"
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {extraction && (
                <div className="flex items-center gap-1.5">
                  {needsCheckFields.length > 0 ? (
                    <div
                      className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 py-0.5 pr-1 pl-2.5 text-xs font-medium text-amber-900 dark:text-amber-200"
                      data-slot="provenance-review-counter"
                    >
                      <span>
                        {needsCheckFields.length}{' '}
                        {needsCheckFields.length === 1
                          ? 'field needs'
                          : 'fields need'}{' '}
                        a check
                      </span>
                      <button
                        className="cursor-pointer rounded-full bg-amber-500/20 px-2 py-0.5 text-xs font-semibold text-amber-950 transition-colors duration-150 hover:bg-amber-500/30 active:scale-[0.97] dark:text-amber-50"
                        data-action="review-next-field"
                        onClick={handleReviewNextField}
                        type="button"
                      >
                        Review
                      </button>
                    </div>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                      data-slot="provenance-review-counter"
                    >
                      <CheckIcon className="size-3" />
                      All fields verified
                    </span>
                  )}
                </div>
              )}
            </div>

            <div
              className="max-h-[430px] flex-1 overflow-auto p-3.5"
              data-slot="provenance-target-pane"
              ref={targetPaneRef}
            >
              {activeViewTab === 'fields' && renderFieldsContent()}
              {activeViewTab === 'json' && renderJsonContent()}
              {activeViewTab === 'schema' && renderSchemaContent()}
            </div>
          </div>

          {tetherGeometry && (
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-20 size-full overflow-visible"
              data-active-field={activeFieldKey ?? ''}
              data-slot="provenance-bezier-overlay"
            >
              <path
                d={tetherGeometry.path}
                fill="none"
                stroke={activeStroke}
                strokeLinecap="round"
                strokeOpacity={0.22}
                strokeWidth={5}
              />
              <path
                d={tetherGeometry.path}
                data-slot="provenance-bezier-path"
                fill="none"
                stroke={activeStroke}
                strokeLinecap="round"
                strokeWidth={1.75}
              />
              <circle
                cx={tetherGeometry.startX}
                cy={tetherGeometry.startY}
                fill={activeStroke}
                r={4}
                stroke="var(--background)"
                strokeWidth={1.5}
              />
              <circle
                cx={tetherGeometry.endX}
                cy={tetherGeometry.endY}
                fill={activeStroke}
                r={3.5}
                stroke="var(--background)"
                strokeWidth={1.5}
              />
            </svg>
          )}
        </div>

        {extraction && (
          <div
            className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/20 px-4 py-2.5 text-xs"
            data-slot="provenance-receipt-footer"
          >
            <div className="flex items-center gap-3">
              <div
                aria-label={`Confidence distribution: ${averageConfidence}% average, ${needsCheckFields.length} to check`}
                className="flex h-5 items-end gap-0.5"
                data-slot="confidence-sparkline"
                role="img"
              >
                {histogramBars.map((bar) => (
                  <span
                    className={cn(
                      'w-1 rounded-xs transition-[background-color,height] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                      bar.tone === 'verified'
                        ? 'bg-emerald-500'
                        : SECTION_TONE_STYLES[bar.tone].sparkBar
                    )}
                    data-bar-state={bar.needsCheck ? 'needs-check' : 'ok'}
                    key={bar.id}
                    style={{ height: `${bar.heightPct}%` }}
                    title={`${bar.label}: ${bar.confidence}%`}
                  />
                ))}
              </div>
              <span className="font-medium text-foreground tabular-nums">
                {averageConfidence}% average
              </span>
              <span className="text-muted-foreground">
                {needsCheckFields.length > 0
                  ? `${needsCheckFields.length} to check`
                  : 'all checked'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {extraction.receipt && (
                <span
                  className="font-mono text-xs text-muted-foreground tabular-nums"
                  data-slot="extraction-receipt"
                >
                  {[
                    extraction.receipt.model,
                    extraction.receipt.cost,
                    extraction.receipt.latency,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              )}
              <Button
                className={cn(
                  'h-7 min-w-[96px] px-3 text-xs transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none',
                  acceptState === 'accepted' &&
                    'bg-emerald-600 text-white hover:bg-emerald-600/90 dark:bg-emerald-500 dark:text-emerald-950'
                )}
                data-slot="accept-all-button"
                data-state={acceptState}
                disabled={acceptState === 'accepting'}
                onClick={handleAcceptAll}
                size="sm"
                type="button"
              >
                {acceptState === 'accepted' ? (
                  <>
                    <CheckIcon className="mr-1 size-3.5" />
                    Accepted
                  </>
                ) : acceptState === 'accepting' ? (
                  'Accepting…'
                ) : (
                  'Accept all'
                )}
              </Button>
            </div>
          </div>
        )}
      </div>

      {renderValidationAndPreview()}
    </div>
  );
}

export type TemplateMailMergePanelProps = Readonly<{
  initialRows: readonly TemplateMergeRow[];
  plugins?: readonly PluginReference[];
  summaryColumns?: readonly string[];
  template: TemplateDocumentInput;
}>;

const DEFAULT_SUMMARY_COLUMNS: readonly string[] = [
  'company_name',
  'jurisdiction',
];

/**
 * Isolated batch mail-merge panel compiling N recipient packets with zero
 * cross-row data leakage and OWASP CWE-1236 sanitized CSV summary output.
 */
export function TemplateMailMergePanel({
  initialRows,
  plugins = DEFAULT_STATIC_PLUGINS,
  summaryColumns = DEFAULT_SUMMARY_COLUMNS,
  template,
}: TemplateMailMergePanelProps) {
  const cleanTemplate = React.useMemo(
    () => stripFieldAnswers(template),
    [template]
  );
  const [selectedIndex, setSelectedIndex] = React.useState(0);

  const batch = React.useMemo(
    () =>
      runBatchMailMerge(cleanTemplate, initialRows, {
        flattenPrefilled: true,
        missingPolicy: 'blank',
        summaryColumns,
      }),
    [cleanTemplate, initialRows, summaryColumns]
  );

  const activePacket = batch.packets[selectedIndex] ?? batch.packets[0];

  const previewEditor = React.useMemo(() => {
    if (!activePacket || !activePacket.ok) return null;
    return createEditor({
      initialValue: activePacket.document as DocumentValue,
      plugins: [...plugins],
    });
  }, [activePacket, plugins]);

  return (
    <div className="flex flex-col gap-4 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">
            Mail Merge ({batch.packets.length} recipients)
          </h3>
          <p className="text-xs text-muted-foreground">
            Select a recipient to preview their compiled agreement.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {batch.packets.map((packet, index) => (
            <Button
              key={packet.recipientId}
              className="h-7 px-2.5 text-xs"
              onClick={() => setSelectedIndex(index)}
              size="sm"
              type="button"
              variant={selectedIndex === index ? 'secondary' : 'outline'}
            >
              {packet.recipientId}
            </Button>
          ))}
        </div>
      </div>

      {previewEditor && (
        <div className="rounded-md border bg-background p-5 text-sm">
          <EditorStatic
            className="break-words whitespace-break-spaces"
            editor={previewEditor}
          />
        </div>
      )}

      <details className="rounded-md border bg-muted/20 px-3 py-2 text-xs">
        <summary className="cursor-pointer font-medium text-muted-foreground select-none hover:text-foreground">
          Export summary CSV
        </summary>
        <pre className="mt-2 overflow-auto rounded-md border bg-background p-3 font-mono text-xs">
          {batch.summaryCsv}
        </pre>
      </details>
    </div>
  );
}
