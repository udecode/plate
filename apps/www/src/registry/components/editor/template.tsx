'use client';

import {
  CheckIcon,
  ChevronRightIcon,
  Code2Icon,
  DownloadIcon,
  FileCodeIcon,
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
  blockOf,
  chainAt,
  createEditor,
  decoration,
  definePlugin,
  DetailsPlugin,
  type DocumentJSON,
  type DOMPart,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  type Plugin,
  provide,
  rangeOf,
  reactRenderFacet,
  selectionOf,
  setProps,
  valueOf,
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
  compileTemplate,
  extractTemplateSchema,
  isSafeTemplatePath,
  isTemplateClauseRule,
  runBatchMailMerge,
  type TemplateClauseRule,
  type TemplateCondition,
  type TemplateDocumentInput,
  type TemplateMergeRow,
  type TemplateSchemaSummary,
} from 'platejs/labs/template';
import {
  LockPlugin,
  lockNodes,
  toggleLock,
  unlockNodes,
  isOwnLocked,
} from 'platejs/lock';
import { useIsOwnLocked } from 'platejs/lock/react';
import {
  useEditor,
  useEditorReadOnly,
  type WidgetProps,
  widgetView,
} from 'platejs/react';
import { EditorStatic, renderStaticHtml } from 'platejs/static';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
import { BaseBasicBlocksKit } from './basic-blocks-spec';
import { BasicMarksKit } from './basic-marks';
import { BaseBasicMarksKit } from './basic-marks-spec';
import { DetailsKit } from './details';
import { BaseDetailsKit, DetailsElementStatic } from './details-shell';
import { FieldKit } from './field';
import { BaseFieldKit } from './field-shell';
import { LockKit } from './lock';
import { TableKit } from './table';
import { BaseTableKit } from './table-shell';
import { BaseTemplateRulePlugin } from './template-plugin';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

/** Marks every `details` clause open so `DetailsPlugin` never folds a clause shut in previews. */
const openDetailsChildren = (nodes: readonly NodeJSON[]): readonly NodeJSON[] =>
  nodes.map((node) =>
    isElementNode(node)
      ? {
          ...node,
          children: openDetailsChildren(node.children),
          ...(node.type === 'details' && { open: true }),
        }
      : node
  );
const openDetailsInDocument = (doc: DocumentJSON): DocumentJSON => ({
  ...doc,
  children: openDetailsChildren(doc.children),
});

/** A signer has to read every clause, so an agreement never folds one shut. */
function OpenDetailsStatic(
  props: React.ComponentProps<typeof DetailsElementStatic>
) {
  'use no memo';

  return (
    <DetailsElementStatic
      {...props}
      attributes={{ ...props.attributes, open: true }}
    />
  );
}

const DEFAULT_STATIC_PLUGINS: readonly Plugin[] = [
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
  ...BaseDetailsKit,
  DetailsPlugin.configure({ component: OpenDetailsStatic }),
  ...BaseTableKit,
  ...BaseFieldKit,
  LockPlugin,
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

const getTemplateRuleAttrs = (node: NodeJSON) => {
  if (
    !isElementNode(node) ||
    TEMPLATE_RULE_EXCLUDED_TYPES.has(node.type) ||
    !isTemplateClauseRule(node.templateRule)
  ) {
    return null;
  }

  const nodeValue = node.templateRule;
  const kind = nodeValue.repeat
    ? 'repeat'
    : nodeValue.else
      ? 'else'
      : nodeValue.elseIf
        ? 'else-if'
        : 'if';
  const label = formatTemplateRuleLabel(nodeValue);
  const isRow = node.type === 'tableRow';

  return {
    attrs: {
      'aria-label': label,
      'data-template-rule': kind,
      'data-template-rule-label': label,
    },
    className: isRow
      ? 'bg-emerald-500/8 outline-1 outline-dashed outline-emerald-500/50'
      : cn(
          'rounded-s-none! border-s-2',
          kind === 'else'
            ? 'border-s-amber-500/70! bg-amber-500/5'
            : 'border-s-indigo-500/70! bg-indigo-500/5',
          // The disclosure button sits in this padding, clear of the bar.
          node.type === 'details' ? 'ps-8' : 'ps-2'
        ),
  };
};

/** Attaches edit-only `templateRule` indicators without wrapping `tableRow` or `details`. */
export const TemplateRulePlugin = [
  BaseTemplateRulePlugin,
  decoration({
    pluginKey: 'templateRule',
    block(node, { readOnly }) {
      const info = readOnly ? null : getTemplateRuleAttrs(node);
      return info
        ? [{ attrs: info.attrs, class: info.className, kind: 'node' }]
        : [];
    },
  }),
  provide(reactRenderFacet, {
    type: 'tableRow',
    useAttributes({ node }) {
      const info = useEditorReadOnly() ? null : getTemplateRuleAttrs(node);
      return info ? { ...info.attrs, className: info.className } : null;
    },
  }),
];

const TEMPLATE_TOKEN_KEY = 'templateToken';
const TEMPLATE_TOKEN_WIDGET = 'template-token';
const TEMPLATE_TOKEN_RE = /\{\{([^{}]+)\}\}/gu;

/**
 * Selects the whole token. A native click would leave the caret inside the pill,
 * where the editor ignores typing.
 */
function selectTemplateToken(event: React.MouseEvent<HTMLElement>) {
  if (event.button !== 0 || event.shiftKey) return;
  const token = event.currentTarget.closest('[data-editor-decoration-replace]');
  const editable = token?.closest<HTMLElement>('[contenteditable="true"]');
  if (!token || !editable) return;
  event.preventDefault();
  editable.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNode(token);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function TemplateTokenWidget({ widget }: WidgetProps) {
  const rest = widget.slice(`${TEMPLATE_TOKEN_WIDGET}:`.length);
  const splitIdx = rest.indexOf(':');
  const variable = splitIdx !== -1 ? rest.slice(splitIdx + 1) : rest;

  return (
    <span
      className="inline-flex max-w-full items-baseline rounded-md bg-blue-500/10 px-1.5 text-[0.875em] leading-[1.45] whitespace-nowrap text-blue-700 ring-1 ring-blue-500/25 ring-inset dark:bg-blue-400/15 dark:text-blue-300 dark:ring-blue-400/30"
      data-slot="template-token"
      data-template-token={variable}
      onMouseDown={selectTemplateToken}
      role="presentation"
      title={`{{${variable}}}`}
    >
      <span className="truncate">{formatVariableLabel(variable)}</span>
    </span>
  );
}

/** Shows each valid `{{variable}}` token as one labeled pill while keeping raw text in the document. */
export const TemplateTokenPlugin = definePlugin({
  key: TEMPLATE_TOKEN_KEY,
  build: () => [
    decoration({
      pluginKey: TEMPLATE_TOKEN_KEY,
      nodes: (state, { visible }) => {
        const out: Array<readonly [NodeKey, DOMPart]> = [];
        for (const range of visible) {
          for (const [, at, node] of state.doc.nodes(range)) {
            if (!isTextNode(node) || !node.text.includes('{{')) continue;
            const line = blockOf(state, at);
            if (!line) continue;
            for (const match of node.text.matchAll(TEMPLATE_TOKEN_RE)) {
              const variable = match[1].trim();
              if (!isSafeTemplatePath(variable)) continue;
              const from = at.pos + match.index;
              const relFrom = from - line.start;
              const key = `${TEMPLATE_TOKEN_WIDGET}:${from}:${variable}`;
              out.push([
                line.key,
                {
                  atomic: true,
                  from: relFrom,
                  key,
                  kind: 'replace',
                  to: relFrom + match[0].length,
                },
              ]);
            }
          }
        }
        return out;
      },
    }),
    widgetView({ component: TemplateTokenWidget, name: TEMPLATE_TOKEN_WIDGET }),
  ],
});

export const TemplateKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...DetailsKit,
  ...TableKit,
  ...FieldKit,
  ...LockKit,
  TemplateRulePlugin,
  TemplateTokenPlugin,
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
  const modelEditor = useEditor();
  const isLocked = useIsOwnLocked();

  const applyRuleToCurrentBlock = (rule: TemplateClauseRule | undefined) => {
    const selRange = rangeOf(selectionOf(editor));
    if (!selRange) return;
    const ancestors = chainAt(editor, selRange.focus);
    let targetIndex = -1;
    if (rule === undefined) {
      for (let i = ancestors.length - 1; i >= 0; i -= 1) {
        if (ancestors[i].node.templateRule !== undefined) {
          targetIndex = i;
          break;
        }
      }
    } else if (rule.repeat) {
      for (let i = ancestors.length - 1; i >= 0; i -= 1) {
        if (ancestors[i].node.type === 'tableRow') {
          targetIndex = i;
          break;
        }
      }
    }
    if (targetIndex < 0) {
      for (let i = ancestors.length - 1; i >= 0; i -= 1) {
        if (
          editor.state.schema.nodes[ancestors[i].node.type]?.inline !== true
        ) {
          targetIndex = i;
          break;
        }
      }
    }
    const targetBlock = targetIndex >= 0 ? ancestors[targetIndex] : undefined;
    if (!targetBlock) return;
    const blockType = targetBlock.node.type;
    if (
      blockType === 'summary' ||
      blockType === 'tableCell' ||
      blockType === 'tableHeaderCell'
    ) {
      return;
    }
    const lockedKeys: NodeKey[] = [];
    for (let i = 0; i <= targetIndex; i += 1) {
      const { key } = ancestors[i];
      if (isOwnLocked(editor, key)) {
        lockedKeys.push(key);
      }
    }
    if (lockedKeys.length > 0) {
      editor.update((tx) => {
        for (const key of lockedKeys) {
          unlockNodes(tx, { at: key });
        }
      });
    }
    editor.update((tx) => {
      setProps(tx, targetBlock.key, {
        templateRule: rule === undefined ? null : rule,
      });
    });
    if (lockedKeys.length > 0) {
      editor.update((tx) => {
        for (let i = lockedKeys.length - 1; i >= 0; i -= 1) {
          lockNodes(tx, { at: lockedKeys[i] });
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

type SourceView = 'closed' | 'paste' | 'preview';

type SignState = 'attempted' | 'open' | 'sealed';

/** Where the agreement stands, which picks the one filled button. */
type AgreementPhase = 'accepting' | 'ready' | 'review' | 'sealed';

const AGREEMENT_PHASES: Readonly<
  Record<
    AgreementPhase,
    Readonly<{ action: string; buttonState: string; status: string }>
  >
> = {
  accepting: {
    action: 'Accepting…',
    buttonState: 'accepting',
    status: 'Draft',
  },
  ready: {
    action: 'Sign & seal',
    buttonState: 'accepted',
    status: 'Ready to sign',
  },
  review: { action: 'Accept all', buttonState: 'idle', status: 'Draft' },
  sealed: { action: 'Download HTML', buttonState: 'sealed', status: 'Sealed' },
};

const AGREEMENT_SHEET_CLASS =
  'mx-auto min-h-full max-w-3xl rounded-md border bg-background p-4 text-sm shadow-xs sm:p-7 [&_h1]:mt-0 [&_h1]:text-2xl [&_h2]:text-lg max-sm:[&_td_[aria-label=Blank]]:w-14';

const LOW_CONFIDENCE_THRESHOLD = 85;

/** Matches the `ps-6` that keeps the intake panel's left gutter free of text. */
const TETHER_GUTTER_PX = 24;

const EMPTY_OPTION = '__empty__';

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

const VERIFIED_JSON_HOVER = 'bg-emerald-500/12 text-foreground';
const VERIFIED_STROKE = '#10b981';

function needsProvenanceReview(field: TemplateFieldProvenance): boolean {
  return field.inferred === true || field.confidence < LOW_CONFIDENCE_THRESHOLD;
}

/** Scrolls only `pane`, so hovering a field never moves the page. */
function revealInPane(pane: HTMLElement, target: Element) {
  const paneRect = pane.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  const center = rect.top + rect.height / 2;
  if (center > paneRect.top && center < paneRect.bottom) return;
  pane.scrollBy({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    top: center - (paneRect.top + paneRect.height / 2),
  });
}

function downloadHtml(html: string, title: string) {
  const slug = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-|-$/gu, '')
    .slice(0, 80);
  const url = URL.createObjectURL(
    // The charset keeps non-ASCII names readable when the file opens on its own.
    new Blob([`<!doctype html><meta charset="utf-8">${html}`], {
      type: 'text/html',
    })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `${slug || 'agreement'}.html`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function IntakeSelect({
  id,
  label,
  onChange,
  options,
  value,
}: {
  id: string;
  label: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<Readonly<{ label: string; value: string }>>;
  value: string;
}) {
  return (
    <Select
      value={value || EMPTY_OPTION}
      onValueChange={(next) => {
        if (next != null) onChange(next === EMPTY_OPTION ? '' : next);
      }}
    >
      <SelectTrigger
        aria-label={label}
        className="w-full min-w-0 bg-background"
        id={id}
        size="sm"
      >
        <SelectValue>
          {options.find((option) => option.value === value)?.label ?? 'Select…'}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value || EMPTY_OPTION}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const JURISDICTION_OPTIONS = [
  { label: 'EU Customers (GDPR Addendum)', value: 'EU' },
  { label: 'Standard Terms (Delaware Law)', value: 'US' },
];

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

  for (const item of spans) {
    let start =
      typeof item.start === 'number' &&
      item.start >= 0 &&
      item.start < sourceText.length
        ? item.start
        : -1;
    let end =
      typeof item.end === 'number' &&
      item.end > start &&
      item.end <= sourceText.length
        ? item.end
        : -1;

    if (start < 0 || end <= start) {
      if (!item.quote) continue;
      const found = sourceText.indexOf(item.quote);
      if (found === -1) continue;
      start = found;
      end = found + item.quote.length;
    }

    located.push({ end, span: item, start });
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

/**
 * Curves a tether from a source quote to its field. Side-by-side panes connect
 * across the gap between them. For stacked panes, pass `gutterPx` to bend the
 * curve through the empty gutter left of both rects, so it never crosses text.
 */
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
  targetClipRect?: Pick<DOMRect, 'bottom' | 'top'>,
  gutterPx?: number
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

  const startY = clampedStartY - containerRect.top;
  const endY = clampedEndY - containerRect.top;

  if (gutterPx !== undefined) {
    const startX = sourceRect.left - containerRect.left;
    const endX = targetRect.left - containerRect.left;
    const bendX = Math.min(startX, endX) - gutterPx;
    const path = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${bendX.toFixed(1)} ${startY.toFixed(1)}, ${bendX.toFixed(1)} ${endY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;

    return { endX, endY, path, startX, startY };
  }

  const forward = targetRect.left >= sourceRect.right - 4;
  const reverse = sourceRect.left >= targetRect.right - 4;
  if (!forward && !reverse) return null;

  const startX =
    (forward ? sourceRect.right : sourceRect.left) - containerRect.left;
  const endX =
    (forward ? targetRect.left : targetRect.right) - containerRect.left;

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
      document: DocumentJSON;
      pending: readonly string[];
    }>
  ) => void;
  plugins?: readonly Plugin[];
  template: TemplateDocumentInput;
}>;

const loadReactServer = () =>
  import('react-dom/server').then((m) => ({
    renderToStaticMarkup:
      m.renderToStaticMarkup ??
      (m as unknown as { default?: typeof m }).default?.renderToStaticMarkup,
  }));

/**
 * Live-compiled agreement beside a schema-derived intake form, with optional
 * source-document provenance review and curved tethers from quote to field. One
 * filled button moves the signer from accepting extracted fields, to signing,
 * to downloading the sealed agreement.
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
  const [signState, setSignState] = React.useState<SignState>('open');

  const [extraction, setExtraction] =
    React.useState<TemplateSourceExtraction | null>(
      () => initialExtraction ?? null
    );
  const [sourceView, setSourceView] = React.useState<SourceView>(() =>
    initialExtraction ? 'preview' : 'closed'
  );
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
  const [accepting, setAccepting] = React.useState(false);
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
      sourceView !== 'preview' ||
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

    const sourceCard = sourcePane.getBoundingClientRect();
    const quote = sourceEl.getBoundingClientRect();

    setTetherGeometry(
      computeProvenanceBezier(
        // Starts at the brief's edge, level with the quote.
        {
          bottom: quote.bottom,
          height: quote.height,
          left: sourceCard.left,
          right: sourceCard.right,
          top: quote.top,
          width: sourceCard.width,
        },
        targetEl.getBoundingClientRect(),
        container.getBoundingClientRect(),
        sourceCard,
        targetPane.getBoundingClientRect(),
        TETHER_GUTTER_PX
      )
    );
  }, [activeFieldKey, activeSpan, activeViewTab, sourceView, visibleSpanIds]);

  React.useEffect(() => {
    const sourcePane = sourcePaneRef.current;
    const quote =
      activeSpan &&
      sourcePane?.querySelector(
        `[data-provenance-span="${CSS.escape(activeSpan.id)}"]`
      );
    if (sourcePane && quote) revealInPane(sourcePane, quote);
  }, [activeSpan]);

  React.useLayoutEffect(() => {
    measureTether();
    const frame = requestAnimationFrame(measureTether);
    return () => cancelAnimationFrame(frame);
  }, [measureTether, data, confirmedKeys, streamStep]);

  React.useEffect(() => {
    if (sourceView !== 'preview' || !extraction) return undefined;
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
  }, [extraction, measureTether, sourceView]);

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
      setSourceView('preview');
      setConfirmedKeys(new Set());
      setPinnedFieldKey(null);
      setHoveredFieldKey(null);
      if (acceptTimerRef.current) clearTimeout(acceptTimerRef.current);
      setAccepting(false);
      setSignState('open');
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
  };

  const focusIntakeField = (selector: string) => {
    setActiveViewTab('fields');
    // The Fields tab may still have to mount.
    requestAnimationFrame(() => {
      const control =
        targetPaneRef.current?.querySelector<HTMLElement>(selector);
      control?.focus({ preventScroll: true });
      control?.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'nearest',
      });
    });
  };

  const handleReviewNextField = () => {
    const nextField = needsCheckFields[0];
    if (!nextField) return;
    if (extraction) setSourceView('preview');
    setPinnedFieldKey(nextField.fieldKey);
    focusIntakeField(
      `[data-provenance-target="${CSS.escape(nextField.fieldKey)}"] :is(input, button)`
    );
  };

  const handleAcceptAll = () => {
    if (!extraction) return;
    setAccepting(true);
    // The same button becomes `Sign & seal`, so a double-click must not sign.
    acceptTimerRef.current = setTimeout(() => {
      acceptTimerRef.current = null;
      setConfirmedKeys(new Set(extraction.fields.map((f) => f.fieldKey)));
      setPinnedFieldKey(null);
      setAccepting(false);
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
    () => (compiled.ok ? readFields(compiled.document as DocumentJSON) : []),
    [compiled]
  );

  const signerRoles = React.useMemo(() => {
    const roles = new Set<string>();
    for (const entry of compiledFields) {
      if (entry.node.role !== 'app') roles.add(entry.node.role);
    }
    return [...roles];
  }, [compiledFields]);

  // Every repeated row carries the same field label, so number the copies.
  const fieldLabels = React.useMemo(() => {
    const idsByLabel = new Map<string, string[]>();
    for (const { fieldId, node } of compiledFields) {
      const key = `${node.role}\0${node.label}`;
      idsByLabel.set(key, [...(idsByLabel.get(key) ?? []), fieldId]);
    }
    return new Map(
      compiledFields.map(({ fieldId, node }) => {
        const ids = idsByLabel.get(`${node.role}\0${node.label}`) ?? [];
        return [
          fieldId,
          ids.length > 1
            ? `${node.label} (${ids.indexOf(fieldId) + 1})`
            : node.label,
        ];
      })
    );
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
      baseDoc: DocumentJSON,
      submissions: readonly FieldSubmission[]
    ): DocumentJSON => {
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
        children: baseDoc.children.map(patchNode) as DocumentJSON['children'],
        ...(baseDoc.roots
          ? {
              roots: Object.fromEntries(
                Object.entries(baseDoc.roots).map(([k, v]) => [
                  k,
                  Array.isArray(v) ? v.map(patchNode) : v,
                ])
              ) as DocumentJSON['roots'],
            }
          : {}),
      };
    },
    []
  );

  const submissions = React.useMemo<readonly FieldSubmission[]>(() => {
    if (!compiled.ok) return [];
    const { prefillSubmission } = compiled;
    const signers = signerRoles.map((role) => ({
      role,
      values: filterRoleValues(role),
    }));

    return compiledFields.some(
      (entry) => entry.node.role === prefillSubmission.role
    )
      ? [prefillSubmission, ...signers]
      : signers;
  }, [compiled, compiledFields, filterRoleValues, signerRoles]);

  const signResult = React.useMemo(
    () =>
      compiled.ok
        ? applyFieldValues(compiled.document as DocumentJSON, submissions)
        : null,
    [compiled, submissions]
  );

  // `applyFieldValues` stops at the first role it refuses. Check each role on top
  // of the ones that passed, so the signer sees every missing field at once.
  const signRefusals = React.useMemo<readonly FieldRefusal[]>(() => {
    if (!compiled.ok || signResult?.ok !== false) return [];
    const passed: FieldSubmission[] = [];
    const found: FieldRefusal[] = [];
    for (const submission of submissions) {
      const checked = applyFieldValues(compiled.document as DocumentJSON, [
        ...passed,
        submission,
      ]);
      if (checked.ok) passed.push(submission);
      else found.push(...checked.refusals);
    }
    return found;
  }, [compiled, signResult, submissions]);

  const agreementEditor = React.useMemo(() => {
    if (!compiled.ok) return null;
    const started = submissions.filter(
      (submission) => Object.keys(submission.values).length > 0
    );
    const applied = applyFieldValues(
      compiled.document as DocumentJSON,
      started
    );
    const previewDoc = applied.ok
      ? applied.document
      : applyPartialPreviewValues(compiled.document as DocumentJSON, started);
    return createEditor({
      initialValue: openDetailsInDocument(previewDoc),
      plugins: [...plugins],
    });
  }, [applyPartialPreviewValues, compiled, plugins, submissions]);

  const phase: AgreementPhase =
    signState === 'sealed'
      ? 'sealed'
      : accepting
        ? 'accepting'
        : needsCheckFields.length > 0
          ? 'review'
          : 'ready';
  const refusals =
    signState === 'attempted' && phase === 'ready' ? signRefusals : [];

  const reopenSealed = () => {
    setSignState((prev) => (prev === 'sealed' ? 'open' : prev));
  };

  const updateDataKey = (key: string, value: unknown) => {
    setData((prev) => ({ ...prev, [key]: value }));
    markFieldHumanVerified(key);
    reopenSealed();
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
    reopenSealed();
  };

  const readRefusal = (refusal: FieldRefusal) => {
    const field =
      'fieldId' in refusal
        ? compiledFields.find((entry) => entry.fieldId === refusal.fieldId)
        : undefined;
    const prefillName =
      compiled.ok && field?.node.role === compiled.prefillSubmission.role
        ? field.node.name
        : undefined;
    const subject =
      (field && fieldLabels.get(field.fieldId)) ??
      formatVariableLabel('role' in refusal ? refusal.role : 'agreement');

    return {
      label:
        refusal.code === 'missing-required'
          ? subject
          : `${subject}: ${refusal.code.replaceAll('-', ' ')}`,
      selector: field
        ? `#${CSS.escape(prefillName ? `var-${prefillName}` : `f-${field.fieldId}`)}`
        : null,
    };
  };

  const handleSign = () => {
    if (!signResult) return;
    if (!signResult.ok) {
      setSignState('attempted');
      const { selector } = readRefusal(signRefusals[0]);
      if (selector) focusIntakeField(selector);
      return;
    }
    setSignState('sealed');
    onSubmitted?.({
      answers: readFieldAnswers(signResult.document),
      document: signResult.document,
      pending: signResult.pending,
    });
  };

  const handleDownload = async () => {
    if (!agreementEditor) return;
    const doc = valueOf(agreementEditor);
    const { renderToStaticMarkup } = await loadReactServer();
    const { data: html } = await renderStaticHtml(doc, {
      plugins: [...plugins],
      renderToStaticMarkup,
    });
    downloadHtml(html, nodeText(doc.children[0]));
  };

  const handlePrimaryAction = () => {
    if (phase === 'review') handleAcceptAll();
    else if (phase === 'ready') handleSign();
    else if (phase === 'sealed') void handleDownload();
  };

  const linkProvenance = (fieldKey: string) => ({
    onBlur: () => {
      setPinnedFieldKey((prev) => (prev === fieldKey ? null : prev));
    },
    onFocus: () => {
      setPinnedFieldKey(fieldKey);
    },
    onMouseEnter: () => {
      setHoveredFieldKey(fieldKey);
    },
    onMouseLeave: () => {
      setHoveredFieldKey((prev) => (prev === fieldKey ? null : prev));
    },
  });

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
                {...(provenance && linkProvenance(variable))}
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
                  <IntakeSelect
                    id={`var-${variable}`}
                    label={variable}
                    onChange={(next) => updateDataKey(variable, next)}
                    options={JURISDICTION_OPTIONS}
                    value={
                      typeof currentValue === 'string' ? currentValue : 'US'
                    }
                  />
                ) : (
                  <Input
                    aria-label={variable}
                    className="h-8"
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
                  {...(rowProvenance && linkProvenance(rowKey))}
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
                        className="h-8"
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
            <p className="text-xs font-medium text-muted-foreground">
              {formatVariableLabel(role)} fills in
            </p>
            {roleFields.map(({ fieldId, node }) => {
              const current = roleValues[role]?.[fieldId];
              const label = fieldLabels.get(fieldId) ?? node.label;
              if (node.kind === 'signature') {
                return (
                  <SignaturePadInput
                    id={`f-${fieldId}`}
                    key={fieldId}
                    label={label}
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
                      id={`f-${fieldId}`}
                      checked={current === true}
                      onChange={(event) =>
                        updateRoleField(role, fieldId, event.target.checked)
                      }
                      type="checkbox"
                    />
                    <span>{label}</span>
                  </label>
                );
              }
              if (node.kind === 'choice') {
                const options = node.options ?? [];
                return (
                  <div className="flex flex-col gap-1" key={fieldId}>
                    <Label className="text-xs" htmlFor={`f-${fieldId}`}>
                      {label}
                    </Label>
                    <IntakeSelect
                      id={`f-${fieldId}`}
                      label={label}
                      onChange={(next) =>
                        updateRoleField(role, fieldId, next || undefined)
                      }
                      options={[
                        { label: 'Select…', value: '' },
                        ...options.filter((option) => option.value !== ''),
                      ]}
                      value={typeof current === 'string' ? current : ''}
                    />
                  </div>
                );
              }
              if (node.kind === 'multiple') {
                const options = node.options ?? [];
                const selected = Array.isArray(current) ? current : [];
                return (
                  <fieldset
                    className="flex flex-col gap-1.5"
                    id={`f-${fieldId}`}
                    key={fieldId}
                    tabIndex={-1}
                  >
                    <legend className="text-xs font-medium">{label}</legend>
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
                      {label}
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
                    {label}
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
                              ? isConfirmed
                                ? VERIFIED_JSON_HOVER
                                : toneStyle.jsonHover
                              : 'hover:bg-muted/60'
                          )}
                          data-provenance-json-key={rowKey}
                          data-provenance-target={rowKey}
                          key={rowKey}
                          type="button"
                          {...linkProvenance(rowKey)}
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
                    ? isConfirmed
                      ? VERIFIED_JSON_HOVER
                      : toneStyle.jsonHover
                    : 'hover:bg-muted/60'
                )}
                data-provenance-json-key={key}
                data-provenance-target={key}
                key={key}
                type="button"
                {...linkProvenance(key)}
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
          {schema.repeats.length} repeat{' '}
          {schema.repeats.length === 1 ? 'table' : 'tables'}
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

  const totalSpans = extraction?.spans.length ?? 0;

  const renderPasteForm = () => (
    <div className="flex flex-col gap-2 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <Label
          className="text-xs text-muted-foreground"
          htmlFor="source-doc-paste"
        >
          Paste a source brief, email, or intake form
        </Label>
        <Input
          aria-label="Source file name"
          className="h-7 w-36 shrink-0 text-base md:text-xs"
          onChange={(event) => setSourceFileNameDraft(event.target.value)}
          value={sourceFileNameDraft}
        />
      </div>
      <textarea
        className="min-h-36 w-full resize-y rounded-md border bg-background p-2.5 font-mono text-base leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring/50 md:text-xs"
        id="source-doc-paste"
        onChange={(event) => setSourceDraft(event.target.value)}
        placeholder="Company Name: Acme GmbH&#10;Effective Date: 2026-12-15&#10;- Analytics Platform | $48,000/yr"
        value={sourceDraft}
      />
      <Button
        className="self-end"
        disabled={!sourceDraft.trim()}
        onClick={handleParseDraftSource}
        size="sm"
        type="button"
        variant="secondary"
      >
        Extract fields
      </Button>
    </div>
  );

  const renderSourceText = () => (
    <div className="px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">
      {sourceSegments.map((segment, index) => {
        if (segment.kind === 'text' || !visibleSpanIds.has(segment.span.id)) {
          return (
            <React.Fragment
              key={segment.kind === 'text' ? `txt-${index}` : segment.span.id}
            >
              {segment.text}
            </React.Fragment>
          );
        }

        const { span: sourceSpan } = segment;
        const isConfirmed = confirmedKeys.has(sourceSpan.fieldKey);
        const isActive = activeFieldKey === sourceSpan.fieldKey;
        const toneStyle = SECTION_TONE_STYLES[sourceSpan.tone];

        return (
          <button
            className="font-inherit max-w-[calc(100%-3ch)] cursor-pointer appearance-none border-0 bg-transparent p-0 text-left align-top text-inherit"
            data-provenance-field={sourceSpan.fieldKey}
            data-provenance-span={sourceSpan.id}
            data-provenance-tone={isConfirmed ? 'verified' : sourceSpan.tone}
            data-state={isActive ? 'active' : 'idle'}
            key={sourceSpan.id}
            onClick={() => {
              const targetPane = targetPaneRef.current;
              const target = targetPane?.querySelector(
                `[data-provenance-target="${CSS.escape(sourceSpan.fieldKey)}"]`
              );
              if (targetPane && target) revealInPane(targetPane, target);
            }}
            type="button"
            {...linkProvenance(sourceSpan.fieldKey)}
          >
            <mark
              className={cn(
                'rounded-xs box-decoration-clone px-1 py-0.25 transition-[background-color,box-shadow,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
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
            </mark>
          </button>
        );
      })}
    </div>
  );

  const renderAgreement = () => (
    <section
      aria-label="Live agreement"
      className="flex min-h-0 min-w-0 flex-col"
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <h3 className="truncate text-sm font-medium">Live agreement</h3>
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
            phase === 'sealed' || (phase === 'ready' && signResult?.ok)
              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
              : 'bg-muted text-muted-foreground'
          )}
          data-slot="agreement-status"
          data-state={phase}
          role="status"
        >
          {phase === 'sealed' && <LockIcon className="size-3" />}
          {phase === 'ready' && !signResult?.ok
            ? 'Awaiting signer'
            : AGREEMENT_PHASES[phase].status}
        </span>

        <div className="ms-auto flex shrink-0 items-center gap-1.5">
          {phase !== 'sealed' && (
            <Button
              aria-label="Download HTML"
              className="extend-touch-target h-7 px-2 text-xs text-muted-foreground"
              disabled={!compiled.ok}
              onClick={() => void handleDownload()}
              size="sm"
              type="button"
              variant="ghost"
            >
              <DownloadIcon className="size-3.5" />
              <span className="max-sm:hidden">Download HTML</span>
            </Button>
          )}
          <Button
            className="extend-touch-target h-7 min-w-24 px-3 text-xs"
            data-slot="accept-all-button"
            data-state={AGREEMENT_PHASES[phase].buttonState}
            disabled={phase === 'accepting' || !compiled.ok}
            onClick={handlePrimaryAction}
            size="sm"
            type="button"
          >
            {phase === 'sealed' && <DownloadIcon className="size-3.5" />}
            {AGREEMENT_PHASES[phase].action}
          </Button>
        </div>
      </header>

      {refusals.length > 0 && (
        <div
          className="flex shrink-0 flex-wrap items-center gap-1.5 border-b bg-amber-500/[0.06] px-3 py-2 text-xs"
          data-slot="agreement-refusals"
          role="alert"
        >
          <span className="font-medium text-amber-900 dark:text-amber-200">
            {refusals.length === 1
              ? '1 field left:'
              : `${refusals.length} fields left:`}
          </span>
          {refusals.map((refusal) => {
            const { label, selector } = readRefusal(refusal);
            return (
              <button
                className="cursor-pointer rounded-full border border-amber-500/45 bg-background px-2 py-0.5 text-amber-900 transition-colors duration-150 hover:bg-amber-500/15 dark:text-amber-200"
                data-refusal={refusal.code}
                key={`${refusal.code}:${selector ?? label}`}
                onClick={() => {
                  if (selector) focusIntakeField(selector);
                }}
                type="button"
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto bg-muted/40 p-3 max-lg:max-h-96 sm:p-5">
        {!compiled.ok ? (
          <ul className="flex flex-col gap-1 text-xs text-destructive">
            {compiled.problems.map((p) => (
              <li key={`${p.code}:${(p.path ?? []).join('.')}:${p.detail}`}>
                {p.code}: {p.detail}
              </li>
            ))}
          </ul>
        ) : (
          agreementEditor && (
            <div
              className={AGREEMENT_SHEET_CLASS}
              data-slot="template-agreement-preview"
            >
              <EditorStatic
                className="break-words whitespace-pre-wrap"
                editor={agreementEditor}
              />
            </div>
          )
        )}
      </div>
    </section>
  );

  const renderIntake = () => (
    <section
      aria-label="Intake and sources"
      className="relative flex min-h-0 min-w-0 flex-col"
      data-slot="provenance-split-pane"
      ref={splitContainerRef}
    >
      <div className="flex h-11 shrink-0 items-center gap-1 border-b ps-3 pe-2">
        <button
          aria-expanded={sourceView !== 'closed'}
          className="group/source me-auto flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs font-medium hover:bg-muted"
          onClick={() => {
            setSourceView((prev) =>
              prev === 'closed' ? (extraction ? 'preview' : 'paste') : 'closed'
            );
          }}
          type="button"
        >
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-aria-expanded/source:rotate-90 motion-reduce:transition-none" />
          <MiddleTruncate>
            {extraction ? extraction.fileName : 'Source brief'}
          </MiddleTruncate>
        </button>
        <Button
          className="h-7 px-2 text-xs"
          onClick={() => {
            setSourceView((prev) =>
              prev === 'paste' && extraction ? 'preview' : 'paste'
            );
            setHoveredFieldKey(null);
            setPinnedFieldKey(null);
          }}
          size="sm"
          type="button"
          variant={sourceView === 'paste' ? 'secondary' : 'ghost'}
        >
          <PencilLine className="size-3.5" />
          {sourceView === 'paste' && extraction ? 'Preview' : 'Paste'}
        </Button>
        <Button
          className="h-7 px-2 text-xs"
          onClick={() => fileInputRef.current?.click()}
          size="sm"
          type="button"
          variant="ghost"
        >
          <FileUp className="size-3.5" />
          Upload
        </Button>
        <input
          accept=".txt,.md,.json,.csv,text/*"
          className="hidden"
          onChange={(event) => void handleSourceFileUpload(event)}
          ref={fileInputRef}
          type="file"
        />
        {totalSpans > 0 && sourceView === 'preview' && (
          <Button
            aria-label="Replay extraction highlights"
            className="size-7"
            onClick={() => startStreamingReplay(totalSpans)}
            size="icon"
            type="button"
            variant="ghost"
          >
            <RotateCcw className="size-3.5" />
          </Button>
        )}
      </div>

      {sourceView !== 'closed' && (
        <div className="shrink-0 border-b bg-muted/20 py-2.5 ps-6 pe-3">
          <div
            className="max-h-72 overflow-auto rounded-md border bg-background data-[view=paste]:max-h-none"
            data-slot="provenance-source-pane"
            data-view={sourceView}
            ref={sourcePaneRef}
          >
            {sourceView === 'paste' ? renderPasteForm() : renderSourceText()}
          </div>
          {streamStep !== null && (
            <div
              className="flex items-center justify-between gap-2 pt-1.5 text-xs text-muted-foreground tabular-nums"
              data-slot="extraction-stream-progress"
            >
              Extracting fields {streamStep} of {totalSpans}
              <div className="h-1 w-24 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full origin-left rounded-full bg-foreground/70 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
                  style={{ transform: `scaleX(${streamStep / totalSpans})` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b ps-6 pe-3">
        <div
          aria-label="Extraction views"
          className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-muted/60 p-0.5"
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
                'cursor-pointer rounded-xs px-2 py-0.5 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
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

        {extraction &&
          (needsCheckFields.length > 0 ? (
            <button
              className="extend-touch-target inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full border border-amber-500/40 bg-amber-500/10 py-0.5 pr-1 pl-2.5 text-xs font-medium whitespace-nowrap text-amber-900 tabular-nums transition-colors duration-150 hover:bg-amber-500/20 dark:text-amber-200"
              data-action="review-next-field"
              data-slot="provenance-review-counter"
              onClick={handleReviewNextField}
              title="Review the next field"
              type="button"
            >
              {needsCheckFields.length}{' '}
              {needsCheckFields.length === 1 ? 'field needs' : 'fields need'} a
              check
              <ChevronRightIcon className="size-3.5" />
            </button>
          ) : (
            <span
              className="inline-flex shrink-0 items-center gap-1 text-xs font-medium whitespace-nowrap text-emerald-700 dark:text-emerald-300"
              data-slot="provenance-review-counter"
            >
              <CheckIcon className="size-3" />
              All fields verified
            </span>
          ))}
      </div>

      <div
        className="min-h-0 flex-1 overflow-auto py-3 ps-6 pe-3 [&_:is(input,button,fieldset)]:scroll-my-16"
        data-slot="provenance-target-pane"
        ref={targetPaneRef}
      >
        {activeViewTab === 'fields' && renderFieldsContent()}
        {activeViewTab === 'json' && renderJsonContent()}
        {activeViewTab === 'schema' && renderSchemaContent()}
      </div>

      {extraction && (
        <div
          className="flex h-9 shrink-0 items-center gap-2 border-t bg-muted/20 ps-6 pe-3 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
          data-slot="provenance-receipt-footer"
        >
          <div
            aria-label={`Confidence distribution: ${averageConfidence}% average, ${needsCheckFields.length} to check`}
            className="flex h-4 shrink-0 items-end gap-0.5"
            data-slot="confidence-sparkline"
            role="img"
          >
            {histogramBars.map((bar) => (
              <span
                className={cn(
                  'w-1 rounded-xs transition-colors duration-150 motion-reduce:transition-none',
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
          <span className="shrink-0 font-medium text-foreground">
            {averageConfidence}% average
          </span>
          {extraction.receipt && (
            <span
              className="ms-auto min-w-0 truncate"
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
        </div>
      )}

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
    </section>
  );

  return (
    <div
      className="grid divide-y lg:h-full lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:divide-x lg:divide-y-0"
      data-slot="template-intake-provenance"
    >
      {renderAgreement()}
      {renderIntake()}
    </div>
  );
}

export type TemplateMailMergePanelProps = Readonly<{
  initialRows: readonly TemplateMergeRow[];
  plugins?: readonly Plugin[];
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
      initialValue: openDetailsInDocument(
        activePacket.document as DocumentJSON
      ),
      plugins: [...plugins],
    });
  }, [activePacket, plugins]);

  return (
    <div className="flex min-h-full flex-col gap-4 bg-muted/40 p-3 sm:p-5">
      <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-2">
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
        <div className={cn(AGREEMENT_SHEET_CLASS, 'w-full')}>
          <EditorStatic
            className="break-words whitespace-pre-wrap"
            editor={previewEditor}
          />
        </div>
      )}

      <details className="mx-auto w-full max-w-3xl rounded-md border bg-background px-3 py-2 text-xs">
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
