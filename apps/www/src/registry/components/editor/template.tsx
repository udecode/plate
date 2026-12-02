'use client';

import {
  CheckIcon,
  Code2Icon,
  DownloadIcon,
  FileCodeIcon,
  ListPlusIcon,
  LockIcon,
  PlusIcon,
  Trash2Icon,
  UsersIcon,
} from 'lucide-react';
import {
  createEditor,
  type EditorDocumentValue,
  type PluginReference,
} from 'platejs';
import {
  applyFieldValues,
  BaseFieldPlugin,
  type FieldRefusal,
  type FieldSubmission,
  type FieldValue,
  readFieldAnswers,
  readFields,
} from 'platejs/field';
import { BaseLockPlugin } from 'platejs/lock';
import { LockPlugin, useIsOwnLocked } from 'platejs/lock/react';
import {
  toReactPlugin,
  useEditor,
  useEditorSelector,
  useModelEditor,
} from 'platejs/react';
import { EditorStatic, renderStaticHtml } from 'platejs/static';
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
import { ToolbarButton } from '@/registry/components/editor/toolbar';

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
import {
  compileTemplate,
  extractTemplateSchema,
  isTemplateClauseRule,
  runBatchMailMerge,
  type TemplateClauseRule,
  type TemplateCondition,
  type TemplateDocumentInput,
  type TemplateMergeRow,
} from './template-compiler';
import { BaseTemplateRulePlugin } from './template-plugin';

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

/**
 * React plugin for `templateRule` block properties. Attaches visual indicators
 * directly through `render.useViewElementAttributes` so `tableRow` and `details`
 * keep valid native HTML structure with zero wrapper DOM nodes.
 */
export const TemplateRulePlugin = toReactPlugin(BaseTemplateRulePlugin).extend({
  render: {
    useViewElementAttributes() {
      return useEditorSelector(
        (editor) => {
          const items: Array<{
            attributes: Record<string, string>;
            key: NonNullable<ReturnType<typeof editor.key>>;
          }> = [];

          const walk = (
            nodes: readonly unknown[],
            basePath: readonly number[]
          ) => {
            for (let i = 0; i < nodes.length; i += 1) {
              const node = nodes[i];
              if (!node || typeof node !== 'object' || Array.isArray(node)) {
                continue;
              }
              const path = [...basePath, i];
              const record = node as Record<string, unknown>;
              if (
                record.templateRule !== undefined &&
                isTemplateClauseRule(record.templateRule)
              ) {
                const key = editor.key(path);
                if (key) {
                  const rule = record.templateRule;
                  const kind = rule.repeat
                    ? 'repeat'
                    : rule.else
                      ? 'else'
                      : rule.elseIf
                        ? 'else-if'
                        : 'if';
                  const label = formatTemplateRuleLabel(rule);
                  const isRow = record.type === 'tableRow';
                  items.push({
                    attributes: {
                      'aria-label': label,
                      className: isRow
                        ? 'bg-emerald-500/8 outline-1 outline-dashed outline-emerald-500/50'
                        : kind === 'else'
                          ? 'border-l-2 border-amber-500/70 bg-amber-500/5 pl-2'
                          : 'border-l-2 border-indigo-500/70 bg-indigo-500/5 pl-2',
                      'data-template-rule': kind,
                      'data-template-rule-label': label,
                    },
                    key,
                  });
                }
              }
              if (Array.isArray(record.children)) {
                walk(record.children, path);
              }
            }
          };

          walk(editor.read.children(), []);
          return items;
        },
        { dependsOn: ['properties', 'structure'] }
      );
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
        ? editor.read.nodes.above({
            match: (n) =>
              (n as Record<string, unknown>).templateRule !== undefined,
          })
        : rule.repeat
          ? editor.read.nodes.above({
              match: (n) => (n as Record<string, unknown>).type === 'tableRow',
            })
          : undefined;
    const blockEntry = ancestorEntry ?? editor.read.nodes.block();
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

    const lockRead = editor.plugin(LockPlugin).read;
    const lockedPaths: number[][] = [];
    for (let depth = 1; depth <= blockPath.length; depth += 1) {
      const ancestorPath = blockPath.slice(0, depth);
      if (lockRead.isOwnLocked(ancestorPath)) {
        lockedPaths.push(ancestorPath);
      }
    }
    if (lockedPaths.length > 0) {
      editor.update((tx) => {
        for (const p of lockedPaths) {
          tx.plugin(BaseLockPlugin).unlock({ at: p });
        }
      });
    }
    editor.update((tx) => {
      if (rule === undefined) {
        tx.nodes.unset('templateRule', { at: blockPath });
      } else {
        tx.nodes.set({ templateRule: rule }, { at: blockPath });
      }
    });
    if (lockedPaths.length > 0) {
      editor.update((tx) => {
        for (let i = lockedPaths.length - 1; i >= 0; i -= 1) {
          tx.plugin(BaseLockPlugin).lock({ at: lockedPaths[i] });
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
      tx.plugin(BaseFieldPlugin).insert({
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
            tx.plugin(BaseLockPlugin).toggle();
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

export type TemplateIntakeViewProps = Readonly<{
  initialData?: Readonly<Record<string, unknown>>;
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

/**
 * Schema-derived Q&A intake form and live-compiled agreement preview.
 * Reads variables, repeating line-item rows, and signer fields directly from
 * the frozen template and compiles live into `<EditorStatic />` with zero
 * mutation of the source template.
 */
export function TemplateIntakeView({
  initialData,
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

  const [data, setData] = React.useState<Record<string, unknown>>(() => ({
    ...initialData,
  }));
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
      : previewResult.editor.read.value();
    const res = await renderStaticHtml(doc, { plugins: [...plugins] });
    setExportedHtml(res.data);
  };

  const repeatSchemas = schema.repeats;
  const topVariables = schema.variables.filter(
    (v) => !repeatSchemas.some((r) => v === r.key || v.startsWith(`${r.as}.`))
  );

  return (
    <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      <div className="flex flex-col gap-4 rounded-lg border bg-card p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Contract Details</h3>
          <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {schema.lockedBlockCount} locked clauses
          </span>
        </div>

        {topVariables.length > 0 && (
          <div className="flex flex-col gap-2.5 border-b pb-3">
            <p className="text-xs font-medium text-muted-foreground">
              Agreement Fields
            </p>
            {topVariables.map((variable) => {
              const currentValue = data[variable];
              const displayLabel = formatVariableLabel(variable);
              if (typeof currentValue === 'boolean') {
                return (
                  <label
                    className="flex items-center gap-2 text-xs"
                    key={variable}
                  >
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
                );
              }
              if (variable === 'jurisdiction') {
                return (
                  <div className="flex flex-col gap-1" key={variable}>
                    <Label className="text-xs" htmlFor={`var-${variable}`}>
                      {displayLabel}
                    </Label>
                    <select
                      aria-label={variable}
                      className="h-9 rounded-md border bg-background px-2 text-sm"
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
                  </div>
                );
              }
              return (
                <div className="flex flex-col gap-1" key={variable}>
                  <Label className="text-xs" htmlFor={`var-${variable}`}>
                    {displayLabel}
                  </Label>
                  <Input
                    aria-label={variable}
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
              {rows.map((row, rowIndex) => (
                <div
                  className="flex flex-col gap-1.5 rounded-md border p-2"
                  key={`${repeat.key}-${rowIndex}`}
                >
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>Row {rowIndex + 1}</span>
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
                  <div className="grid grid-cols-2 gap-1.5">
                    {itemCols.map((col) => (
                      <Input
                        aria-label={`${repeat.key} row ${rowIndex + 1} ${col}`}
                        key={col}
                        onChange={(event) => {
                          const nextRows = rows.map((entry, idx) =>
                            idx === rowIndex
                              ? { ...entry, [col]: event.target.value }
                              : entry
                          );
                          updateDataKey(repeat.key, nextRows);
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
                </div>
              ))}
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
                        value={
                          typeof current === 'number' ? String(current) : ''
                        }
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
      </div>

      <div className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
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
                'min-h-[360px] rounded-md border bg-background p-5 text-sm'
              )}
            >
              <EditorStatic editor={previewResult.editor} />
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
      initialValue: activePacket.document as EditorDocumentValue,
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
          <EditorStatic editor={previewEditor} />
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
