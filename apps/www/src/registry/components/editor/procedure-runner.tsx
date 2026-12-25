'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ListTodoIcon,
  LockIcon,
  PlayIcon,
  XIcon,
} from 'lucide-react';
import {
  type Editor as PlateEditor,
  type EditorDocumentValue,
  type ElementNode,
  PLUGINS,
  type Value,
  nodesById,
  listMarker,
  provide,
  injectFacet,
  slotFacet,
} from 'platejs';
import type { CalloutAction } from 'platejs/callout';
import { detailsSetOpen } from 'platejs/details';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  fillsField,
  fitsField,
  type FieldValue,
  readFields,
} from 'platejs/field';
import { FieldPlugin } from 'platejs/field/react';
import {
  type EditorElementProps,
  EditorElement,
  EditorRoot,
  ListPlugin,
  type RenderNodeWrapper,
  useCreateEditor,
  useEditor,
  useForeignSurface,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  CalloutActionProvider,
  type CalloutActionRuntimeState,
  CalloutKit,
} from '@/registry/components/editor/callout';
import { DetailsKit } from '@/registry/components/editor/details';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { IndentKit } from '@/registry/components/editor/indent';

const EMPTY_OPTION = '__empty__';

/** Gate rules controlling when a workflow callout action can execute in a run. */
export type ProcedureActionGate = Readonly<{
  actionId: string;
  calloutId: string;
  requireConfirm?: boolean;
  requireSignOff?: boolean;
  requiredFieldIds?: readonly string[];
  requiredRoles?: readonly string[];
  requiredStepIds?: readonly string[];
}>;

/** Rule linking a diagnostic field answer to a Details branch block. */
export type ProcedureBranchRule = Readonly<{
  detailsId: string;
  equals: boolean | number | string;
  fieldId: string;
}>;

/** Declarative execution rules pinned alongside a procedure template. */
export type ProcedureRules = Readonly<{
  actionGates?: readonly ProcedureActionGate[];
  branchRules?: readonly ProcedureBranchRule[];
  requireConfirmKinds?: readonly string[];
  requireSignOffStepIds?: readonly string[];
  stopStepIds?: readonly string[];
}>;

/** A single runnable task step extracted from a procedure template. */
export type ProcedureStepSummary = Readonly<{
  index: number;
  label: string;
  stepId: string;
}>;

/** A workflow callout action extracted from a procedure template. */
export type ProcedureActionSummary = Readonly<{
  action: CalloutAction;
  calloutId: string;
  key: string;
}>;

/** Extracted runnable structure of a Plate procedure template. */
export type ProcedureOutline = Readonly<{
  actions: readonly ProcedureActionSummary[];
  detailsIds: readonly string[];
  fieldIds: readonly string[];
  steps: readonly ProcedureStepSummary[];
}>;

/** Recorded completion state of a single checklist step inside one run. */
export type ProcedureStepState = Readonly<{
  actor: string;
  at: number;
  checked: boolean;
}>;

/** Recorded execution receipt of a single callout action inside one run. */
export type ProcedureActionReceipt = Readonly<{
  actionId: string;
  actor: string;
  at: number;
  calloutId: string;
  message?: string;
  status: 'completed' | 'denied' | 'failed' | 'running';
}>;

/** Append-only audit event recorded during a procedure run. */
export type ProcedureAuditEvent = Readonly<{
  actor: string;
  at: number;
  detail?: string;
  id: string;
  kind:
    | 'action-completed'
    | 'action-denied'
    | 'action-failed'
    | 'action-started'
    | 'field-updated'
    | 'run-started'
    | 'step-checked'
    | 'step-unchecked';
  /** Names the event in History instead of the generic title for its kind. */
  label?: string;
  targetId?: string;
}>;

/** Isolated execution state of one procedure run, strictly separate from the template. */
export type ProcedureRunState = Readonly<{
  actionReceipts: Readonly<Record<string, ProcedureActionReceipt>>;
  events: readonly ProcedureAuditEvent[];
  fieldValues: Readonly<Record<string, FieldValue>>;
  revisionHash: string;
  runId: string;
  startedAt: number;
  startedBy: string;
  steps: Readonly<Record<string, ProcedureStepState>>;
}>;

/** Result of invoking a workflow callout action inside `<ProcedureRunView />`. */
export type ProcedureActionResult = Readonly<{
  message?: string;
  ok: boolean;
}>;

/** Stable composite key for a callout action across duplicated callouts. */
export const procedureActionKey = (calloutId: string, actionId: string) =>
  `${calloutId}:${actionId}`;

const textEncoder = new TextEncoder();

/** Deterministic lexicographically sorted canonical JSON for stable revision hashing. */
export function canonicalProcedureJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalProcedureJson(item))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const parts: string[] = [];

  for (const key of keys) {
    const entry = record[key];
    if (entry === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalProcedureJson(entry)}`);
  }

  return `{${parts.join(',')}}`;
}

const compareCodeUnit = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const stripRootsMap = (roots: unknown): Record<string, unknown> => {
  if (!roots || typeof roots !== 'object' || Array.isArray(roots)) return {};
  const record = roots as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort(compareCodeUnit)) {
    out[key] = stripNodeMutableState(record[key]);
  }
  return out;
};

const stripNodeMutableState = (node: unknown): unknown => {
  if (Array.isArray(node)) {
    return node.map(stripNodeMutableState);
  }
  if (!node || typeof node !== 'object') {
    return node;
  }

  const record = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (record.type === 'field' && key === 'value') continue;
    if (record.listType === 'task' && key === 'checked') continue;
    if (key === 'children') {
      out[key] = stripNodeMutableState(value);
    } else if (key === 'roots') {
      out[key] = stripRootsMap(value);
    } else {
      out[key] = value;
    }
  }

  return out;
};

const normalizeTemplateDoc = (
  template: EditorDocumentValue | Value
): Record<string, unknown> => {
  if (!('children' in template)) {
    return { children: stripNodeMutableState(template) };
  }

  return {
    children: stripNodeMutableState(template.children),
    ...(template.roots ? { roots: stripRootsMap(template.roots) } : {}),
  };
};

const canonicalizeProcedureRules = (rules?: ProcedureRules) => ({
  actionGates: (rules?.actionGates ?? [])
    .map((gate) => ({
      actionId: gate.actionId,
      calloutId: gate.calloutId,
      ...(gate.requireConfirm ? { requireConfirm: true } : {}),
      ...(gate.requireSignOff ? { requireSignOff: true } : {}),
      ...(gate.requiredFieldIds?.length
        ? {
            requiredFieldIds: [...gate.requiredFieldIds].sort(compareCodeUnit),
          }
        : {}),
      ...(gate.requiredRoles?.length
        ? { requiredRoles: [...gate.requiredRoles].sort(compareCodeUnit) }
        : {}),
      ...(gate.requiredStepIds?.length
        ? { requiredStepIds: [...gate.requiredStepIds].sort(compareCodeUnit) }
        : {}),
    }))
    .sort((a, b) =>
      compareCodeUnit(
        `${a.calloutId}:${a.actionId}`,
        `${b.calloutId}:${b.actionId}`
      )
    ),
  branchRules: (rules?.branchRules ?? [])
    .map((rule) => ({
      detailsId: rule.detailsId,
      equals: rule.equals,
      fieldId: rule.fieldId,
    }))
    .sort((a, b) =>
      compareCodeUnit(
        `${a.detailsId}:${a.fieldId}:${typeof a.equals}:${String(a.equals)}`,
        `${b.detailsId}:${b.fieldId}:${typeof b.equals}:${String(b.equals)}`
      )
    ),
  ...(rules?.requireConfirmKinds?.length
    ? {
        requireConfirmKinds: [...rules.requireConfirmKinds].sort(
          compareCodeUnit
        ),
      }
    : {}),
  ...(rules?.requireSignOffStepIds?.length
    ? {
        requireSignOffStepIds: [...rules.requireSignOffStepIds].sort(
          compareCodeUnit
        ),
      }
    : {}),
  stopStepIds: [...(rules?.stopStepIds ?? [])].sort(compareCodeUnit),
});

/** Compute the canonical SHA-256 revision pin over both the normalized template and its rules. */
export async function computeProcedureRevisionHash(
  template: EditorDocumentValue | Value,
  rules?: ProcedureRules
): Promise<string> {
  const canonical = canonicalProcedureJson({
    rules: canonicalizeProcedureRules(rules),
    template: normalizeTemplateDoc(template),
  });
  const bytes = textEncoder.encode(canonical);
  const digest = await crypto.subtle.digest('SHA-256', bytes);

  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

const extractText = (node: unknown): string => {
  if (!node || typeof node !== 'object') return '';
  const record = node as Record<string, unknown>;
  if (typeof record.text === 'string') return record.text;
  if (Array.isArray(record.children)) {
    return record.children.map(extractText).join('').trim();
  }
  return '';
};

const getRootBlocks = (template: EditorDocumentValue | Value): unknown[] => {
  if (!('children' in template)) return [...template];
  const blocks: unknown[] = [...template.children];
  if (template.roots) {
    for (const key of Object.keys(template.roots).sort(compareCodeUnit)) {
      const rootNodes = template.roots[key];
      if (Array.isArray(rootNodes)) blocks.push(...rootNodes);
    }
  }
  return blocks;
};

/** Extract task steps, workflow callout actions, details branches, and inline fields from a template. */
export function extractProcedureOutline(
  template: EditorDocumentValue | Value
): ProcedureOutline {
  const steps: ProcedureStepSummary[] = [];
  const actions: ProcedureActionSummary[] = [];
  const detailsIds: string[] = [];
  const fieldIds: string[] = [];

  const visit = (nodes: readonly unknown[]) => {
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const record = node as Record<string, unknown>;

      if (record.listType === 'task' && typeof record.id === 'string') {
        steps.push({
          index: steps.length,
          label: extractText(record) || `Step ${steps.length + 1}`,
          stepId: record.id,
        });
      }

      if (
        record.type === 'callout' &&
        typeof record.id === 'string' &&
        Array.isArray(record.actions)
      ) {
        for (const item of record.actions) {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as CalloutAction).id === 'string' &&
            typeof (item as CalloutAction).label === 'string'
          ) {
            const rawAction = item as CalloutAction;
            const trimmedId = rawAction.id.trim();
            const action: CalloutAction =
              trimmedId === rawAction.id
                ? rawAction
                : { ...rawAction, id: trimmedId };
            actions.push({
              action,
              calloutId: record.id,
              key: procedureActionKey(record.id, trimmedId),
            });
          }
        }
      }

      if (record.type === 'details' && typeof record.id === 'string') {
        detailsIds.push(record.id);
      }

      if (record.type === 'field' && typeof record.fieldId === 'string') {
        fieldIds.push(record.fieldId);
      }

      if (Array.isArray(record.children)) {
        visit(record.children);
      }
    }
  };

  visit(getRootBlocks(template));

  return { actions, detailsIds, fieldIds, steps };
}

const AUDIT_EVENT_LABELS: Record<ProcedureAuditEvent['kind'], string> = {
  'action-completed': 'Action completed',
  'action-denied': 'Action blocked',
  'action-failed': 'Action failed',
  'action-started': 'Action started',
  'field-updated': 'Field updated',
  'run-started': 'Run started',
  'step-checked': 'Step completed',
  'step-unchecked': 'Step reopened',
};

const auditTimeFormat = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  hourCycle: 'h23',
  minute: '2-digit',
});

const formatProcedureActor = (actor: string): string => {
  const stripped = actor.replace(/^agent:/, '');
  return stripped
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join(' ');
};

/** Initialize an isolated procedure run pinned to `revisionHash`. */
export function createProcedureRun(
  options: Readonly<{
    actor: string;
    nowMs?: number;
    revisionHash: string;
    runId?: string;
  }>
): ProcedureRunState {
  const now = options.nowMs ?? Date.now();
  const runId = options.runId ?? `run-${now.toString(36)}`;

  return {
    actionReceipts: {},
    events: [
      {
        actor: options.actor,
        at: now,
        detail: options.revisionHash
          ? 'Pinned to current template'
          : 'Run initialized',
        id: `evt-${now}-0`,
        kind: 'run-started',
        targetId: runId,
      },
    ],
    fieldValues: {},
    revisionHash: options.revisionHash,
    runId,
    startedAt: now,
    startedBy: options.actor,
    steps: {},
  };
}

/** Determine whether a checklist step is blocked by an incomplete earlier Stop Step. */
export function getStepGateState(
  outline: ProcedureOutline,
  run: ProcedureRunState,
  rules: ProcedureRules | undefined,
  stepId: string
): Readonly<{
  blocked: boolean;
  blockedByLabel?: string;
  blockedByStepId?: string;
}> {
  const stopSteps = new Set(rules?.stopStepIds);
  if (stopSteps.size === 0) return { blocked: false };

  const target = outline.steps.find((step) => step.stepId === stepId);
  if (!target) return { blocked: false };

  for (const step of outline.steps) {
    if (step.index >= target.index) break;
    if (stopSteps.has(step.stepId) && !run.steps[step.stepId]?.checked) {
      return {
        blocked: true,
        blockedByLabel: step.label,
        blockedByStepId: step.stepId,
      };
    }
  }

  return { blocked: false };
}

const overlayFieldValues = (
  node: unknown,
  fieldValues: Readonly<Record<string, FieldValue>>
): unknown => {
  if (Array.isArray(node)) {
    return node.map((child) => overlayFieldValues(child, fieldValues));
  }
  if (!node || typeof node !== 'object') return node;

  const next: Record<string, unknown> = {
    ...(node as Record<string, unknown>),
  };

  if (next.type === 'field' && typeof next.fieldId === 'string') {
    // Always strip template-embedded field values so run state is the sole source of truth.
    delete next.value;
    if (Object.hasOwn(fieldValues, next.fieldId)) {
      const val = fieldValues[next.fieldId];
      if (val !== undefined) {
        next.value = val;
      }
    }
  }
  if (Array.isArray(next.children)) {
    next.children = overlayFieldValues(next.children, fieldValues);
  }
  if (
    next.roots &&
    typeof next.roots === 'object' &&
    !Array.isArray(next.roots)
  ) {
    const nextRoots: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(
      next.roots as Record<string, unknown>
    )) {
      nextRoots[k] = overlayFieldValues(v, fieldValues);
    }
    next.roots = nextRoots;
  }

  return next;
};

/** Determine whether a workflow callout action is currently enabled under step, field, and role gates. */
export function getActionGateState(
  template: EditorDocumentValue | Value,
  outline: ProcedureOutline,
  run: ProcedureRunState,
  rules: ProcedureRules | undefined,
  calloutId: string,
  actionId: string,
  actorRole?: string,
  actionKind?: string
): Readonly<{
  disabled: boolean;
  disabledReason?: string;
  requireConfirm: boolean;
}> {
  const normalizedActionId = actionId.trim();
  const gate = rules?.actionGates?.find(
    (entry) =>
      entry.calloutId === calloutId &&
      entry.actionId.trim() === normalizedActionId
  );
  const confirmKinds = new Set(rules?.requireConfirmKinds);
  const resolvedKind =
    actionKind ??
    outline.actions.find(
      (entry) =>
        entry.calloutId === calloutId &&
        entry.action.id.trim() === normalizedActionId
    )?.action.kind;
  const requireConfirm = Boolean(
    gate?.requireConfirm || (resolvedKind && confirmKinds.has(resolvedKind))
  );

  if (!gate) return { disabled: false, requireConfirm };

  const stepLabels = new Map(outline.steps.map((s) => [s.stepId, s.label]));

  for (const reqStepId of gate.requiredStepIds ?? []) {
    if (!run.steps[reqStepId]?.checked) {
      const label = stepLabels.get(reqStepId) ?? reqStepId;
      return {
        disabled: true,
        disabledReason: `Complete "${label}" first.`,
        requireConfirm,
      };
    }
  }

  if (gate.requiredFieldIds && gate.requiredFieldIds.length > 0) {
    const docWithValues = overlayFieldValues(template, run.fieldValues) as
      | EditorDocumentValue
      | Value;
    const fields = readFields(docWithValues);
    const byId = new Map(fields.map((entry) => [entry.fieldId, entry]));

    for (const reqFieldId of gate.requiredFieldIds) {
      const entry = byId.get(reqFieldId);
      if (entry && entry.applies === false) {
        continue;
      }
      const node = entry?.node;
      const value = run.fieldValues[reqFieldId];

      if (
        !entry ||
        entry.applies !== true ||
        !node ||
        !fillsField(node, value)
      ) {
        return {
          disabled: true,
          disabledReason: `Fill "${node?.label ?? reqFieldId}" first.`,
          requireConfirm,
        };
      }
    }
  }

  if (
    gate.requiredRoles &&
    gate.requiredRoles.length > 0 &&
    (!actorRole || !gate.requiredRoles.includes(actorRole))
  ) {
    return {
      disabled: true,
      disabledReason: `Requires role: ${gate.requiredRoles.join(' or ')}.`,
      requireConfirm,
    };
  }

  return { disabled: false, requireConfirm };
}

/** Toggle a checklist step inside external `ProcedureRunState` while enforcing Stop-Step gates. */
export function toggleProcedureStep(
  run: ProcedureRunState,
  outline: ProcedureOutline,
  rules: ProcedureRules | undefined,
  input: Readonly<{
    actor: string;
    checked: boolean;
    nowMs?: number;
    stepId: string;
  }>
): ProcedureRunState {
  if (input.checked) {
    const gate = getStepGateState(outline, run, rules, input.stepId);
    if (gate.blocked) return run;
  }

  const now = input.nowMs ?? Date.now();
  const label =
    outline.steps.find((s) => s.stepId === input.stepId)?.label ?? input.stepId;

  return {
    ...run,
    events: [
      ...run.events,
      {
        actor: input.actor,
        at: now,
        detail: label,
        id: `evt-${now}-${run.events.length}`,
        kind: input.checked ? 'step-checked' : 'step-unchecked',
        targetId: input.stepId,
      },
    ],
    steps: {
      ...run.steps,
      [input.stepId]: {
        actor: input.actor,
        at: now,
        checked: input.checked,
      },
    },
  };
}

/** Write a validated field answer into external `ProcedureRunState` and append an audit event. */
export function setProcedureFieldValue(
  run: ProcedureRunState,
  template: EditorDocumentValue | Value,
  input: Readonly<{
    actor: string;
    fieldId: string;
    nowMs?: number;
    value: FieldValue | undefined;
  }>
): ProcedureRunState {
  const fields = readFields(template);
  const entry = fields.find((item) => item.fieldId === input.fieldId);
  if (!entry) return run;
  if (input.value !== undefined && !fitsField(entry.node, input.value)) {
    return run;
  }

  const nextValues = { ...run.fieldValues };
  if (input.value === undefined) {
    delete nextValues[input.fieldId];
  } else {
    nextValues[input.fieldId] = input.value;
  }

  const now = input.nowMs ?? Date.now();
  const detail = `${entry.node.label} = ${input.value === undefined ? '(cleared)' : Array.isArray(input.value) ? input.value.join(', ') : String(input.value)}`;

  return {
    ...run,
    events: [
      ...run.events,
      {
        actor: input.actor,
        at: now,
        detail,
        id: `evt-${now}-${run.events.length}`,
        kind: 'field-updated',
        targetId: input.fieldId,
      },
    ],
    fieldValues: nextValues,
  };
}

/** Record an action execution lifecycle transition inside external `ProcedureRunState`. */
export function recordProcedureAction(
  run: ProcedureRunState,
  input: Readonly<{
    actionId: string;
    actor: string;
    calloutId: string;
    label?: string;
    message?: string;
    nowMs?: number;
    status: ProcedureActionReceipt['status'];
  }>
): ProcedureRunState {
  const now = input.nowMs ?? Date.now();
  const key = procedureActionKey(input.calloutId, input.actionId);
  const eventKind: ProcedureAuditEvent['kind'] =
    input.status === 'running'
      ? 'action-started'
      : input.status === 'completed'
        ? 'action-completed'
        : input.status === 'denied'
          ? 'action-denied'
          : 'action-failed';

  return {
    ...run,
    actionReceipts: {
      ...run.actionReceipts,
      [key]: {
        actionId: input.actionId,
        actor: input.actor,
        at: now,
        calloutId: input.calloutId,
        ...(input.message ? { message: input.message } : {}),
        status: input.status,
      },
    },
    events: [
      ...run.events,
      {
        actor: input.actor,
        at: now,
        detail: input.message ?? `${input.calloutId}:${input.actionId}`,
        id: `evt-${now}-${run.events.length}`,
        kind: eventKind,
        ...(input.label ? { label: input.label } : {}),
        targetId: key,
      },
    ],
  };
}

type ProcedureRunViewContextValue = Readonly<{
  actor: string;
  actorRole?: string;
  fieldApplies: ReadonlyMap<string, boolean | null>;
  fieldSuggestions?: Readonly<Record<string, readonly string[]>>;
  highlightedStepId?: string;
  onFieldChange: (fieldId: string, value: FieldValue | undefined) => void;
  onStepToggle: (stepId: string, checked: boolean) => void;
  outline: ProcedureOutline;
  renderStepCallout?: (step: ProcedureStepSummary) => React.ReactNode;
  rules?: ProcedureRules;
  run: ProcedureRunState;
}>;

const ProcedureRunViewContext =
  React.createContext<ProcedureRunViewContextValue | null>(null);

type ListWrapper = RenderNodeWrapper<typeof ListPlugin>;

function ProcedureStepCallout({
  at,
  children,
}: Readonly<{ at: unknown; children: React.ReactNode }>) {
  const { attach, surfaceProps } = useForeignSurface({
    at,
    exitOnEscape: false,
  });

  return (
    <div
      {...surfaceProps}
      ref={attach}
      className="py-1.5 select-none"
      data-slot="procedure-step-callout"
    >
      {children}
    </div>
  );
}

const ProcedureBlockList: ListWrapper = (props) => {
  const { listStyle, listType } = props.element;

  if (!listType || listType === 'bulleted') return undefined;

  return function ProcedureBlockListWrapper(innerProps) {
    const ctx = React.useContext(ProcedureRunViewContext);
    const {
      attach: attachCheckboxSurface,
      surfaceProps: checkboxSurfaceProps,
    } = useForeignSurface({
      at: innerProps.element,
      exitOnEscape: false,
    });
    const {
      attach: attachStopBadgeSurface,
      surfaceProps: stopBadgeSurfaceProps,
    } = useForeignSurface({
      at: innerProps.element,
      exitOnEscape: false,
    });
    const isTask = listType === 'task';
    const isNumbered = listType === 'numbered';
    const InnerList = isNumbered ? 'ol' : 'ul';
    const marker = listMarker(innerProps.editor, innerProps.element);
    const listStart = isNumbered ? marker?.ordinal : undefined;
    const markerStyle =
      isNumbered && listStart === undefined
        ? 'none'
        : (marker?.cssStyle ?? listStyle ?? (isNumbered ? 'decimal' : 'none'));
    const stepId = innerProps.element.id ?? '';
    const checked = ctx?.run.steps[stepId]?.checked === true;
    const isStop = Boolean(ctx?.rules?.stopStepIds?.includes(stepId));
    const gate = ctx
      ? getStepGateState(ctx.outline, ctx.run, ctx.rules, stepId)
      : { blocked: false };
    const highlighted = isTask && ctx?.highlightedStepId === stepId;
    const step = isTask
      ? ctx?.outline.steps.find((entry) => entry.stepId === stepId)
      : undefined;
    const callout = step && ctx?.renderStepCallout?.(step);

    return (
      <InnerList
        className={cn(
          'relative m-0 p-0',
          highlighted &&
            'isolate before:absolute before:-inset-y-1.5 before:-start-8 before:-end-2 before:-z-10 before:rounded-md before:border before:border-amber-500/50 before:bg-amber-500/10'
        )}
        data-list-marker={marker?.label}
        start={isNumbered ? listStart : undefined}
        style={{ listStyleType: markerStyle }}
      >
        <li
          className={
            isTask ? cn('list-none', gate.blocked && 'opacity-60') : undefined
          }
          data-highlighted={highlighted || undefined}
          data-procedure-step-id={isTask ? stepId : undefined}
          data-state={
            isTask
              ? checked
                ? 'done'
                : gate.blocked
                  ? 'blocked'
                  : 'pending'
              : undefined
          }
        >
          {isTask && (
            <div
              {...checkboxSurfaceProps}
              ref={attachCheckboxSurface}
              className="absolute -start-6 top-0 flex h-[1lh] items-center select-none has-[+.py-1]:top-1"
            >
              <Checkbox
                aria-label={
                  gate.blocked
                    ? `Blocked until "${gate.blockedByLabel}" is complete`
                    : checked
                      ? 'Mark step incomplete'
                      : 'Mark step complete'
                }
                checked={checked}
                className="border-foreground/35 disabled:opacity-100 data-[state=checked]:border-primary"
                disabled={gate.blocked}
                title={
                  gate.blocked
                    ? `Complete "${gate.blockedByLabel}" first`
                    : isStop
                      ? 'Required stop step'
                      : undefined
                }
                onCheckedChange={(value) => {
                  if (!ctx || gate.blocked) return;
                  ctx.onStepToggle(stepId, value === true);
                }}
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
              />
            </div>
          )}
          <div
            className={cn(
              'flex flex-wrap items-baseline gap-2',
              isTask && checked && 'text-muted-foreground line-through'
            )}
          >
            <div className="min-w-0 flex-1">{innerProps.children}</div>
            {isTask && isStop && !checked && (
              <span
                {...stopBadgeSurfaceProps}
                ref={attachStopBadgeSurface}
                className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300"
              >
                <LockIcon className="size-2.5" />
                Stop step
              </span>
            )}
          </div>
          {callout && (
            <ProcedureStepCallout at={innerProps.element}>
              {callout}
            </ProcedureStepCallout>
          )}
        </li>
      </InnerList>
    );
  };
};

const getRunInstanceKey = (run: ProcedureRunState): string =>
  `${run.runId}:${run.startedAt}:${run.events[0]?.id ?? ''}:${run.revisionHash}`;

function ProcedureFieldElement(props: EditorElementProps<typeof FieldPlugin>) {
  const { element } = props;
  const ctx = React.useContext(ProcedureRunViewContext);
  const { attach: attachFieldSurface, surfaceProps: fieldSurfaceProps } =
    useForeignSurface({
      at: element,
      exitOnEscape: false,
    });
  const value = ctx?.run.fieldValues[element.fieldId];
  const applies = ctx ? ctx.fieldApplies.get(element.fieldId) === true : true;
  const skipped = !applies;
  const roleAllowed = !ctx?.actorRole || element.role === ctx.actorRole;
  const disabled = skipped || !roleAllowed;
  const runKey = ctx ? getRunInstanceKey(ctx.run) : '';
  const serializedValue =
    value === undefined
      ? ''
      : Array.isArray(value)
        ? value.join(', ')
        : String(value);
  const [draftState, setDraftState] = React.useState<{
    base: string;
    runKey: string;
    text: string;
  } | null>(null);
  const draft =
    draftState &&
    draftState.runKey === runKey &&
    draftState.base === serializedValue
      ? draftState.text
      : serializedValue;

  const commitDraft = (raw: string) => {
    setDraftState(null);
    if (raw === serializedValue) return;
    if (!raw) {
      ctx?.onFieldChange(element.fieldId, undefined);
      return;
    }
    if (element.kind === 'number') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed !== value) {
        ctx?.onFieldChange(element.fieldId, parsed);
      }
      return;
    }
    ctx?.onFieldChange(element.fieldId, raw);
  };

  const suggestions =
    element.kind === 'text' && !disabled && !draft
      ? ctx?.fieldSuggestions?.[element.fieldId]
      : undefined;

  return (
    <EditorElement
      {...props}
      as="span"
      className="m-0.5 inline-block max-w-full align-baseline select-none"
      attributes={{
        ...props.attributes,
        'data-procedure-field-id': element.fieldId,
        'data-slot': 'procedure-field',
      }}
    >
      <span
        {...fieldSurfaceProps}
        ref={attachFieldSurface}
        className={cn(
          'inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-1 rounded-md border px-2 py-0.5 align-baseline text-xs',
          skipped
            ? 'border-dashed opacity-50'
            : 'border-primary/40 bg-primary/5 text-foreground'
        )}
        data-slot="procedure-field-pill"
      >
        <span className="font-medium text-muted-foreground">
          {element.label}
          {element.required && !skipped ? '*' : ''}:
        </span>
        <span className="inline-flex max-w-full items-center">
          {element.kind === 'choice' ? (
            <Select
              disabled={disabled}
              value={typeof value === 'string' ? value : EMPTY_OPTION}
              onValueChange={(next) => {
                if (next == null) return;

                ctx?.onFieldChange(
                  element.fieldId,
                  next === EMPTY_OPTION ? undefined : next
                );
              }}
            >
              <SelectTrigger
                aria-label={element.label}
                className="h-6 gap-1 bg-background px-2 text-xs data-[size=sm]:h-6 [&_svg]:size-3.5"
                size="sm"
              >
                <SelectValue>
                  {(
                    (element.options ?? []) as ReadonlyArray<{
                      readonly label: string;
                      readonly value: string;
                    }>
                  ).find((option) => option.value === value)?.label ??
                    'Select…'}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EMPTY_OPTION}>Select…</SelectItem>
                {(
                  (element.options ?? []) as ReadonlyArray<{
                    readonly label: string;
                    readonly value: string;
                  }>
                ).map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : element.kind === 'multiple' ? (
            <span
              aria-label={element.label}
              className="inline-flex flex-wrap items-center gap-1.5"
              role="group"
            >
              {(
                (element.options ?? []) as ReadonlyArray<{
                  readonly label: string;
                  readonly value: string;
                }>
              ).map((option) => {
                const selected = Array.isArray(value)
                  ? value.includes(option.value)
                  : false;

                return (
                  <label
                    key={option.value}
                    className="inline-flex items-center gap-1 text-xs"
                  >
                    <input
                      checked={selected}
                      disabled={disabled}
                      type="checkbox"
                      onChange={(event) => {
                        const current = Array.isArray(value) ? value : [];
                        const next = event.target.checked
                          ? [...new Set([...current, option.value])]
                          : current.filter((item) => item !== option.value);
                        ctx?.onFieldChange(
                          element.fieldId,
                          next.length > 0 ? next : undefined
                        );
                      }}
                    />
                    <span>{option.label}</span>
                  </label>
                );
              })}
            </span>
          ) : element.kind === 'checkbox' ? (
            <input
              aria-label={element.label}
              checked={value === true}
              disabled={disabled}
              type="checkbox"
              onChange={(event) => {
                ctx?.onFieldChange(element.fieldId, event.target.checked);
              }}
            />
          ) : (
            <input
              aria-label={element.label}
              className="h-6 w-32 max-w-full rounded-md border border-input bg-background px-2 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              disabled={disabled}
              placeholder={skipped ? 'Not applicable' : element.label}
              type={
                element.kind === 'number'
                  ? 'number'
                  : element.kind === 'date'
                    ? 'date'
                    : 'text'
              }
              value={draft}
              onBlur={() => commitDraft(draft)}
              onChange={(event) => {
                setDraftState({
                  base: serializedValue,
                  runKey,
                  text: event.target.value,
                });
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
                  event.preventDefault();
                  commitDraft(draft);
                }
              }}
            />
          )}
        </span>
        {suggestions?.map((suggestion) => (
          <Button
            key={suggestion}
            className="bg-primary/10 text-primary hover:bg-primary/20"
            size="xs"
            type="button"
            variant="secondary"
            onClick={() => ctx?.onFieldChange(element.fieldId, suggestion)}
          >
            Use {suggestion}
          </Button>
        ))}
      </span>
      {props.children}
    </EditorElement>
  );
}

const buildRunFieldAppliesMap = (
  template: EditorDocumentValue | Value,
  fieldValues: Readonly<Record<string, FieldValue>>
): ReadonlyMap<string, boolean | null> => {
  const docWithValues = overlayFieldValues(template, fieldValues) as
    | EditorDocumentValue
    | Value;
  const evaluated = readFields(docWithValues);

  return new Map(evaluated.map((entry) => [entry.fieldId, entry.applies]));
};

function ProcedureBranchRevealer({
  fieldValues,
  rules,
}: Readonly<{
  fieldValues: Readonly<Record<string, FieldValue>>;
  rules?: ProcedureRules;
}>) {
  const editor = useEditor();

  React.useEffect(() => {
    for (const branch of rules?.branchRules ?? []) {
      if (fieldValues[branch.fieldId] === branch.equals) {
        const match = nodesById(editor, branch.detailsId);
        const key = match ? editor.key(match.node) : undefined;
        if (key !== undefined) {
          detailsSetOpen(editor, key, true);
        }
      }
    }
  }, [editor, fieldValues, rules]);

  return null;
}

/** Isolated, read-only procedure runner over a frozen template with external run state and audit trail. */
export function ProcedureRunView({
  actor,
  actorRole,
  className,
  defaultShowAudit = false,
  fieldSuggestions,
  headerActions,
  headerStart,
  highlightedStepId,
  onAction,
  onRunChange,
  renderStepCallout,
  rules,
  run,
  template,
}: Readonly<{
  actor: string;
  actorRole?: string;
  className?: string;
  defaultShowAudit?: boolean;
  /** One-click answers offered inside empty text fields, keyed by field ID. */
  fieldSuggestions?: Readonly<Record<string, readonly string[]>>;
  headerActions?: React.ReactNode;
  headerStart?: React.ReactNode;
  /** Checklist step to call attention to, such as one waiting on a person. */
  highlightedStepId?: string;
  onAction?: (
    invocation: Readonly<{
      action: CalloutAction;
      calloutId: string;
      run: ProcedureRunState;
    }>
  ) => Promise<ProcedureActionResult> | ProcedureActionResult;
  onRunChange: (next: ProcedureRunState) => void;
  /** Renders interactive content directly under a checklist step. */
  renderStepCallout?: (step: ProcedureStepSummary) => React.ReactNode;
  rules?: ProcedureRules;
  run: ProcedureRunState;
  template: Value;
}>) {
  const [showAudit, setShowAudit] = React.useState(defaultShowAudit);
  const frozenTemplate = React.useMemo(
    () => structuredClone(template),
    [template]
  );
  const outline = React.useMemo(
    () => extractProcedureOutline(frozenTemplate),
    [frozenTemplate]
  );
  const fieldApplies = React.useMemo(
    () => buildRunFieldAppliesMap(frozenTemplate, run.fieldValues),
    [frozenTemplate, run.fieldValues]
  );

  const runEditor = useCreateEditor(
    {
      initialValue: frozenTemplate,
      plugins: [
        ...BasicBlocksKit,
        ...BasicMarksKit,
        ...IndentKit,
        ListPlugin.configure({
          targetPlugins: [
            PLUGINS.heading,
            PLUGINS.paragraph,
            PLUGINS.blockquote,
            PLUGINS.codeBlock,
            PLUGINS.details,
            PLUGINS.image,
            PLUGINS.upload,
          ],
        }),
        provide(injectFacet, {
          inject: {
            isElement: true,
            nodeProps: {
              nodeKey: 'listType',
              query: ({
                nodeProps,
              }: {
                readonly nodeProps: { readonly element?: ElementNode };
              }) => nodeProps.element?.listType === 'bulleted',
              transformProps: ({
                editor,
                element,
                props,
              }: {
                readonly editor: PlateEditor;
                readonly element?: ElementNode;
                readonly props: React.HTMLAttributes<HTMLElement>;
              }) => {
                const marker = element
                  ? listMarker(editor, element)
                  : undefined;

                return {
                  ...props,
                  'data-list-marker': marker?.label,
                  role: 'listitem',
                  style: {
                    ...props.style,
                    display: 'list-item',
                    listStyleType: marker?.cssStyle ?? element?.listStyle,
                  },
                };
              },
            },
          },
          pluginKey: ListPlugin.key,
        }),
        provide(slotFacet, {
          component: ProcedureBlockList,
          name: 'wrapNodeChildren',
          pluginKey: ListPlugin.key,
        }),
        ...DetailsKit,
        ...CalloutKit,
        FieldPlugin,
        nodeView({
          component: ProcedureFieldElement,
          hydrate: 'eager',
          type: FieldPlugin.key,
        }),
      ],
    },
    [frozenTemplate]
  );

  const completedSteps = outline.steps.filter((step) =>
    Boolean(run.steps[step.stepId]?.checked)
  ).length;

  const runRef = React.useRef(run);
  React.useLayoutEffect(() => {
    runRef.current = run;
  }, [run]);

  const handleStepToggle = React.useCallback(
    (stepId: string, checked: boolean) => {
      const next = toggleProcedureStep(runRef.current, outline, rules, {
        actor,
        checked,
        stepId,
      });
      onRunChange(next);
    },
    [actor, onRunChange, outline, rules]
  );

  const handleFieldChange = React.useCallback(
    (fieldId: string, value: FieldValue | undefined) => {
      const next = setProcedureFieldValue(runRef.current, frozenTemplate, {
        actor,
        fieldId,
        value,
      });
      onRunChange(next);
    },
    [actor, frozenTemplate, onRunChange]
  );

  const inFlightActionsRef = React.useRef<Set<string>>(new Set());

  const getActionState = React.useCallback(
    (calloutId: string, action: CalloutAction): CalloutActionRuntimeState => {
      const gate = getActionGateState(
        frozenTemplate,
        outline,
        run,
        rules,
        calloutId,
        action.id,
        actorRole,
        action.kind
      );
      const receipt =
        run.actionReceipts[procedureActionKey(calloutId, action.id)];
      if (!onAction) {
        return {
          disabled: true,
          disabledReason: 'No action handler configured.',
          message: receipt?.message,
          requireConfirm: gate.requireConfirm,
          status: receipt?.status ?? 'idle',
        };
      }

      return {
        disabled: gate.disabled,
        disabledReason: gate.disabledReason,
        message: receipt?.message,
        requireConfirm: gate.requireConfirm,
        status: receipt?.status ?? 'idle',
      };
    },
    [actorRole, frozenTemplate, onAction, outline, rules, run]
  );

  const handleAction = React.useCallback(
    async ({
      action,
      calloutId,
    }: {
      action: CalloutAction;
      calloutId: string;
    }) => {
      if (!onAction) return;

      const activeRun = runRef.current;
      const startedRunKey = getRunInstanceKey(activeRun);
      const actionKey = procedureActionKey(calloutId, action.id);
      const flightKey = `${startedRunKey}:${actionKey}`;
      if (
        inFlightActionsRef.current.has(flightKey) ||
        activeRun.actionReceipts[actionKey]?.status === 'running'
      ) {
        return;
      }

      const gate = getActionGateState(
        frozenTemplate,
        outline,
        activeRun,
        rules,
        calloutId,
        action.id,
        actorRole,
        action.kind
      );
      if (gate.disabled) {
        const denied = recordProcedureAction(activeRun, {
          actionId: action.id,
          actor,
          calloutId,
          message: gate.disabledReason,
          status: 'denied',
        });
        onRunChange(denied);
        return;
      }

      inFlightActionsRef.current.add(flightKey);
      const started = recordProcedureAction(activeRun, {
        actionId: action.id,
        actor,
        calloutId,
        message: `Running ${action.label}…`,
        status: 'running',
      });
      onRunChange(started);

      try {
        const result = await onAction({ action, calloutId, run: started });
        const latest = runRef.current;
        if (getRunInstanceKey(latest) !== startedRunKey) return;
        const baseRun =
          latest.events.length >= started.events.length ? latest : started;
        const finished = recordProcedureAction(baseRun, {
          actionId: action.id,
          actor,
          calloutId,
          message:
            result.message ??
            (result.ok
              ? `Completed "${action.label}"`
              : `Failed "${action.label}"`),
          status: result.ok ? 'completed' : 'failed',
        });
        onRunChange(finished);
      } catch (error) {
        const latest = runRef.current;
        if (getRunInstanceKey(latest) !== startedRunKey) return;
        const baseRun =
          latest.events.length >= started.events.length ? latest : started;
        const failed = recordProcedureAction(baseRun, {
          actionId: action.id,
          actor,
          calloutId,
          message:
            error instanceof Error ? error.message : 'Action execution failed',
          status: 'failed',
        });
        onRunChange(failed);
      } finally {
        inFlightActionsRef.current.delete(flightKey);
      }
    },
    [actor, actorRole, frozenTemplate, onAction, onRunChange, outline, rules]
  );

  const contextValue = React.useMemo<ProcedureRunViewContextValue>(
    () => ({
      actor,
      actorRole,
      fieldApplies,
      fieldSuggestions,
      highlightedStepId,
      onFieldChange: handleFieldChange,
      onStepToggle: handleStepToggle,
      outline,
      renderStepCallout,
      rules,
      run,
    }),
    [
      actor,
      actorRole,
      fieldApplies,
      fieldSuggestions,
      handleFieldChange,
      handleStepToggle,
      highlightedStepId,
      outline,
      renderStepCallout,
      rules,
      run,
    ]
  );

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border bg-background',
        className
      )}
      data-slot="procedure-run-view"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-2.5 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          {headerStart ?? (
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <PlayIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              Active run
            </span>
          )}
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <CheckIcon className="size-3.5" />
            {completedSteps}/{outline.steps.length} steps
          </span>
        </div>
        <div className="flex w-full flex-wrap items-center justify-between gap-1.5 sm:ms-auto sm:w-auto sm:justify-end">
          {headerActions}
          <button
            aria-expanded={showAudit}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors hover:bg-accent',
              showAudit
                ? 'border-border bg-secondary text-secondary-foreground'
                : 'border-transparent bg-transparent text-muted-foreground hover:text-foreground'
            )}
            type="button"
            onClick={() => setShowAudit((prev) => !prev)}
          >
            <ListTodoIcon className="size-3.5" />
            History ({run.events.length})
          </button>
        </div>
      </div>

      <div
        className={cn(
          'grid',
          showAudit && 'lg:grid-cols-[minmax(0,1fr)_300px]'
        )}
      >
        <ProcedureRunViewContext.Provider value={contextValue}>
          <CalloutActionProvider
            getActionState={getActionState}
            mode="run"
            onAction={handleAction}
          >
            <EditorRoot editor={runEditor} readOnly>
              <ProcedureBranchRevealer
                fieldValues={run.fieldValues}
                rules={rules}
              />
              <EditorFrame className="min-h-[420px]">
                <EditorContainer>
                  <Editor variant="demo" />
                </EditorContainer>
              </EditorFrame>
            </EditorRoot>
          </CalloutActionProvider>
        </ProcedureRunViewContext.Provider>

        {showAudit && (
          <aside
            aria-label="Procedure audit trail"
            className="relative border-t bg-muted/20 lg:border-t-0 lg:border-l"
            data-slot="procedure-audit-trail"
          >
            <div className="flex max-h-[360px] flex-col gap-2 overflow-y-auto p-3 lg:absolute lg:inset-0 lg:max-h-none">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold text-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <ListTodoIcon className="size-3.5" />
                  Run history
                </span>
                <button
                  aria-label="Close history"
                  className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  type="button"
                  onClick={() => setShowAudit(false)}
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
              <ol className="flex flex-col gap-1.5 text-xs">
                {[...run.events].reverse().map((event) => (
                  <li
                    key={event.id}
                    className="rounded-md border bg-background px-2.5 py-1.5"
                    data-event-kind={event.kind}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {event.label ?? AUDIT_EVENT_LABELS[event.kind]}
                      </span>
                      <span className="shrink-0">
                        {formatProcedureActor(event.actor)} ·{' '}
                        <time
                          className="tabular-nums"
                          dateTime={new Date(event.at).toISOString()}
                          suppressHydrationWarning
                        >
                          {auditTimeFormat.format(event.at)}
                        </time>
                      </span>
                    </div>
                    {event.detail && (
                      <p className="mt-0.5 text-muted-foreground">
                        {event.detail}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
