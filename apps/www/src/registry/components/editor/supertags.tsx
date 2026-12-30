'use client';

import { cn } from 'cn';
import {
  BracesIcon,
  CheckIcon,
  Columns3Icon,
  Grid2X2Icon,
  LockIcon,
  PlusIcon,
  TableIcon,
} from 'lucide-react';
import type { DocumentJSON } from 'platejs';
import { recordGet } from 'platejs';
import {
  type ResolvedSupertagField,
  type SupertagBaseViewSpec,
  type SupertagDocumentRecord,
  type SupertagGeneratedColumnSpec,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  type WorkspaceButtonAction,
  type WorkspaceButtonDefinition,
  evaluateInlineFormula,
  evaluateSupertagBaseView,
  evaluateWorkspaceButtonDisabled,
  expandSupertagDescendants,
  normalizeSupertagId,
  planSupertagCellPatch,
  resolveEffectiveDocSchema,
  resolveSupertagRegistry,
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  SUPERTAG_TAGS_RECORD_KEY,
  SUPERTAG_TAGS_RECORD_SET,
} from 'platejs/labs/workspace/supertags';
import {
  type EditorElementProps,
  EditorElement,
  useEditorReadOnly,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';

import {
  type SupertagRecordWritableEditor,
  BaseActionButtonPlugin,
  BaseInlineFormulaPlugin,
  BaseSupertagPlugin,
  SUPERTAG_ELEMENT_TYPE,
  supertagPropsRecordSet,
  supertagTagsRecordSet,
} from './supertags-plugin';

export interface SupertagsRuntimeValue {
  readonly activeDocId?: string;
  readonly docs: readonly SupertagDocumentRecord[];
  readonly onRunButton?: (
    button: WorkspaceButtonDefinition,
    sourceDocId: string
  ) => void;
  readonly onSelectTag?: (tag: string) => void;
  readonly registry: SupertagSchemaRegistry;
}

export const SupertagsRuntimeContext =
  React.createContext<SupertagsRuntimeValue>({
    docs: [],
    registry: { schemas: {}, version: 0 },
  });

export function SupertagsRuntimeProvider({
  children,
  value,
}: {
  children: React.ReactNode;
  value: SupertagsRuntimeValue;
}) {
  return (
    <SupertagsRuntimeContext.Provider value={value}>
      {children}
    </SupertagsRuntimeContext.Provider>
  );
}

const TAG_TONES: Readonly<Record<string, string>> = {
  amber: 'bg-amber-500/10 text-amber-800 ring-amber-500/25 dark:text-amber-300',
  emerald:
    'bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300',
  sky: 'bg-sky-500/10 text-sky-700 ring-sky-500/25 dark:text-sky-300',
};

const tagTone = (registry: SupertagSchemaRegistry, tag: string) =>
  TAG_TONES[registry.schemas[tag]?.color ?? ''] ??
  'bg-muted text-foreground ring-border';

const numberFormat = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
});

const usdFormat = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 0,
  style: 'currency',
});

const usdCompactFormat = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 0,
  notation: 'compact',
  style: 'currency',
});

const isCurrencyField = (
  field?: Pick<ResolvedSupertagField, 'key' | 'label'>
) =>
  field?.key === 'amount' ||
  field?.key === 'budget' ||
  Boolean(field?.label?.includes('$'));

const isCurrencyFormula = (expression: string) =>
  /\.(?:amount|budget)\b/i.test(expression);

const formatOptionLabel = (option: string) =>
  option.length > 0 && option === option.toLowerCase()
    ? option[0].toUpperCase() + option.slice(1)
    : option;

const formatScalar = (
  value: SupertagScalarValue | undefined,
  field?: Pick<ResolvedSupertagField, 'key' | 'label' | 'type'>
) => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'number') {
    return isCurrencyField(field)
      ? usdFormat.format(value)
      : numberFormat.format(value);
  }
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'string' && field?.type === 'select') {
    return formatOptionLabel(value);
  }
  return String(value);
};

export function SupertagPill({
  className,
  registry,
  tag,
  ...props
}: React.ComponentProps<'span'> & {
  registry: SupertagSchemaRegistry;
  tag: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center rounded-md px-1.5 font-mono text-xs font-medium ring-1 ring-inset',
        tagTone(registry, tag),
        className
      )}
      data-slot="supertag-pill"
      {...props}
    >
      <span className="opacity-60">#</span>
      {tag}
    </span>
  );
}

function SupertagInfoPopover({
  children,
  onSelectTag,
  registry,
  tag,
}: {
  children: React.ReactNode;
  onSelectTag?: (tag: string) => void;
  registry: SupertagSchemaRegistry;
  tag: string;
}) {
  const schema = registry.schemas[tag];
  const resolved = resolveSupertagRegistry(registry).resolved[tag];

  return (
    <Popover>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3 text-xs">
        <div className="flex items-center gap-2">
          <SupertagPill registry={registry} tag={tag} />
          <span className="font-medium">{schema?.label ?? 'Unknown tag'}</span>
        </div>
        {schema?.description && (
          <p className="mt-2 text-muted-foreground">{schema.description}</p>
        )}
        <div className="mt-3 text-xs font-medium text-muted-foreground uppercase">
          Inherits
        </div>
        <ol
          className="mt-1 flex flex-wrap items-center gap-1"
          data-slot="supertag-mro"
        >
          {(resolved?.mro ?? [tag]).map((id, index) => (
            <li className="flex items-center gap-1" key={id}>
              {index > 0 && <span className="text-muted-foreground">→</span>}
              <SupertagPill registry={registry} tag={id} />
            </li>
          ))}
        </ol>
        {resolved && (
          <div className="mt-2.5 space-y-1 text-muted-foreground">
            {Object.values(resolved.fields).map((field) => (
              <div
                className="flex items-center justify-between gap-2"
                key={field.key}
              >
                <span className="text-foreground">
                  {field.label ?? field.key}
                </span>
                <span className="font-mono text-xs">#{field.definedOn}</span>
              </div>
            ))}
          </div>
        )}
        {onSelectTag && (
          <button
            className="mt-3 text-xs font-medium text-foreground underline-offset-2 hover:underline"
            onClick={() => onSelectTag(tag)}
            type="button"
          >
            Filter view by #{tag}
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function SupertagElement(props: EditorElementProps) {
  const { onSelectTag, registry } = React.useContext(SupertagsRuntimeContext);
  const rawTag = typeof props.element.tag === 'string' ? props.element.tag : '';
  const tag = normalizeSupertagId(rawTag) || rawTag;

  return (
    <EditorElement
      {...props}
      contentEditable={false}
      className="my-1 me-1 inline-flex h-6 items-center align-middle"
    >
      <SupertagInfoPopover
        onSelectTag={onSelectTag}
        registry={registry}
        tag={tag}
      >
        <button
          className="inline-flex h-6 cursor-pointer items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
        >
          <SupertagPill className="h-6" registry={registry} tag={tag} />
        </button>
      </SupertagInfoPopover>
    </EditorElement>
  );
}

export function InlineFormulaElement(props: EditorElementProps) {
  const { activeDocId, docs, registry } = React.useContext(
    SupertagsRuntimeContext
  );
  const expression =
    typeof props.element.expression === 'string'
      ? props.element.expression
      : '';
  const currentDoc = docs.find((doc) => doc.docId === activeDocId);
  const result = evaluateInlineFormula(expression, {
    currentDoc,
    docs,
    registry,
  });
  const display = result.ok
    ? typeof result.value === 'number'
      ? isCurrencyFormula(expression)
        ? usdFormat.format(result.value)
        : numberFormat.format(result.value)
      : result.formatted || '—'
    : 'error';

  return (
    <EditorElement
      {...props}
      contentEditable={false}
      className="my-1 me-1 inline-flex h-6 items-center align-middle"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-md bg-muted px-1.5 font-mono text-xs font-medium tabular-nums',
              result.ok ? 'text-foreground' : 'text-destructive'
            )}
            data-slot="inline-formula"
            data-state={result.ok ? 'ok' : 'error'}
          >
            <span className="text-muted-foreground">=</span>
            {display}
          </span>
        </TooltipTrigger>
        <TooltipContent className="font-mono">
          {result.ok ? expression : `${expression} · ${result.errorMessage}`}
        </TooltipContent>
      </Tooltip>
    </EditorElement>
  );
}

const isButtonAction = (value: unknown): value is WorkspaceButtonAction =>
  typeof value === 'object' &&
  value !== null &&
  'kind' in value &&
  typeof value.kind === 'string';

const completedButtonLabel = (
  action: WorkspaceButtonAction | null,
  fallback: string
) => {
  if (action?.kind === 'setProperty' && typeof action.value === 'string') {
    return formatOptionLabel(action.value);
  }
  return fallback;
};

export function ActionButtonElement(props: EditorElementProps) {
  const { activeDocId, docs, onRunButton, registry } = React.useContext(
    SupertagsRuntimeContext
  );
  const readOnly = useEditorReadOnly();
  const { action } = props.element;
  const buttonId =
    typeof props.element.buttonId === 'string' ? props.element.buttonId : '';
  const disableIf =
    typeof props.element.disableIf === 'string'
      ? props.element.disableIf
      : undefined;
  const label =
    typeof props.element.label === 'string' ? props.element.label : '';
  const currentDoc = docs.find((doc) => doc.docId === activeDocId);
  const validAction = isButtonAction(action) ? action : null;
  const button: WorkspaceButtonDefinition | null = validAction
    ? { action: validAction, disableIf, id: buttonId, label }
    : null;
  const state = button
    ? evaluateWorkspaceButtonDisabled(button, { currentDoc, docs, registry })
    : { disabled: true };
  const completed = !readOnly && Boolean(currentDoc) && state.disabled;
  const disabled = readOnly || state.disabled || !currentDoc;

  return (
    <EditorElement
      {...props}
      contentEditable={false}
      className="my-1 me-1 inline-flex h-6 items-center align-middle"
    >
      <button
        className={cn(
          'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
          completed
            ? 'cursor-default border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            : 'border-transparent bg-primary text-primary-foreground shadow-xs hover:bg-primary/90 disabled:cursor-default disabled:opacity-50'
        )}
        data-slot="action-button"
        data-state={disabled ? 'disabled' : 'ready'}
        disabled={disabled}
        onClick={() => {
          if (button && currentDoc) onRunButton?.(button, currentDoc.docId);
        }}
        title={disableIf ? `Completed when ${disableIf}` : undefined}
        type="button"
      >
        {completed && <CheckIcon className="size-3 shrink-0" />}
        <span>
          {completed ? completedButtonLabel(validAction, label) : label}
        </span>
      </button>
    </EditorElement>
  );
}

const toScalar = (value: unknown): SupertagScalarValue | undefined => {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return undefined;
};

/** Reads a doc's canonical `#1` supertag records, falling back to its summary tags. */
export function readSupertagRecord(
  editor: SupertagRecordWritableEditor | null | undefined,
  summary: Readonly<{
    collection?: string;
    id: string;
    tags: readonly string[];
    title: string;
  }>
): SupertagDocumentRecord {
  const props = editor
    ? recordGet(editor, supertagPropsRecordSet, SUPERTAG_PROPS_RECORD_KEY)
    : undefined;
  const tagRow = editor
    ? recordGet(editor, supertagTagsRecordSet, SUPERTAG_TAGS_RECORD_KEY)
    : undefined;
  const properties: Record<string, SupertagScalarValue> = {};
  for (const [key, raw] of Object.entries(props ?? {})) {
    const value = toScalar(raw);
    if (value !== undefined) properties[key] = value;
  }
  const rawTags: readonly unknown[] = Array.isArray(tagRow?.tags)
    ? tagRow.tags
    : summary.tags;
  return {
    ...(summary.collection ? { collection: summary.collection } : {}),
    docId: summary.id,
    properties,
    supertags: rawTags
      .filter((tag): tag is string => typeof tag === 'string')
      .map(normalizeSupertagId)
      .filter(Boolean),
    title: summary.title,
  };
}

/** Builds a new document whose title, `#supertag` chips, and `#1` records match `doc`. */
export function createSupertagDocValue(
  doc: SupertagDocumentRecord,
  body = '',
  checklist?: ReadonlyArray<{
    readonly checked?: boolean;
    readonly text: string;
  }>
): DocumentJSON {
  return {
    children: [
      { children: [{ text: doc.title }], level: 1, type: 'heading' },
      {
        children: doc.supertags.flatMap((tag) => [
          { text: '' },
          { children: [{ text: '' }], tag, type: SUPERTAG_ELEMENT_TYPE },
          { text: ' ' },
        ]),
        type: 'paragraph',
      },
      { children: [{ text: body }], type: 'paragraph' },
      ...(checklist && checklist.length > 0
        ? [
            {
              children: [{ text: 'Kickoff checklist' }],
              level: 3,
              type: 'heading',
            },
            ...checklist.map((item) => ({
              checked: Boolean(item.checked),
              children: [{ text: item.text }],
              indent: 1,
              listType: 'task',
              type: 'paragraph',
            })),
          ]
        : []),
    ],
    records: {
      [SUPERTAG_PROPS_RECORD_SET]: {
        [SUPERTAG_PROPS_RECORD_KEY]: { ...doc.properties },
      },
      [SUPERTAG_TAGS_RECORD_SET]: {
        [SUPERTAG_TAGS_RECORD_KEY]: { tags: [...doc.supertags] },
      },
    },
  };
}

export const SupertagPlugin = BaseSupertagPlugin;
export const InlineFormulaPlugin = BaseInlineFormulaPlugin;
export const ActionButtonPlugin = BaseActionButtonPlugin;

export const SupertagsKit = [
  SupertagPlugin,
  nodeView({
    component: SupertagElement,
    type: SupertagPlugin.key,
  }),
  InlineFormulaPlugin,
  nodeView({
    component: InlineFormulaElement,
    type: InlineFormulaPlugin.key,
  }),
  ActionButtonPlugin,
  nodeView({
    component: ActionButtonElement,
    type: ActionButtonPlugin.key,
  }),
];

const parseFieldInput = (
  field: ResolvedSupertagField,
  raw: string
): SupertagScalarValue => {
  if (raw.trim() === '') return null;
  if (field.type === 'number') {
    const parsed = Number(raw.replaceAll(/[$,\s]/gu, ''));
    return Number.isFinite(parsed) ? parsed : raw;
  }
  return raw.trim();
};

const EMPTY_SELECT_VALUE = '__empty__';

function SupertagFieldControl({
  doc,
  field,
  onPatch,
  registry,
}: {
  doc: SupertagDocumentRecord;
  field: ResolvedSupertagField;
  onPatch: (field: string, value: SupertagScalarValue) => void;
  registry: SupertagSchemaRegistry;
}) {
  const [error, setError] = React.useState<string>();
  const [editing, setEditing] = React.useState(false);
  const value = Object.hasOwn(doc.properties, field.key)
    ? doc.properties[field.key]
    : (field.defaultValue ?? null);
  const rawShown = value === null || value === undefined ? '' : String(value);
  const formattedShown =
    field.type === 'number' && typeof value === 'number'
      ? formatScalar(value, field)
      : rawShown;

  if (field.locked) {
    return (
      <span
        className="inline-flex h-6 items-center gap-1 px-1.5 text-xs font-medium text-foreground tabular-nums"
        data-slot="supertag-field"
        data-state="locked"
        title={`Locked by #${field.definedOn}`}
      >
        {formatScalar(value, field)}
        <LockIcon className="size-3 text-muted-foreground" />
      </span>
    );
  }

  const commit = (next: SupertagScalarValue) => {
    if (next === value) return;
    const plan = planSupertagCellPatch({
      doc,
      field: field.key,
      nextValue: next,
      registry,
    });
    setError(plan.ok ? undefined : plan.errorMessage);
    if (plan.ok) onPatch(field.key, next);
  };

  const controlClass =
    'h-6 min-w-0 rounded-md border border-transparent bg-transparent px-1.5 text-xs leading-normal text-foreground outline-none hover:border-border focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 data-[state=invalid]:border-destructive';

  if (field.type === 'select') {
    const selectValue = rawShown || EMPTY_SELECT_VALUE;
    return (
      <Select
        onValueChange={(next) =>
          commit(next === EMPTY_SELECT_VALUE ? null : next)
        }
        value={selectValue}
      >
        <SelectTrigger
          aria-label={field.label ?? field.key}
          className={cn(
            controlClass,
            'w-auto gap-1 py-0 shadow-none data-[size=sm]:h-6 *:data-[slot=select-value]:line-clamp-none [&_svg]:size-3'
          )}
          data-slot="supertag-field"
          data-state={error ? 'invalid' : 'idle'}
          size="sm"
        >
          <SelectValue placeholder="—">
            {rawShown ? formatOptionLabel(rawShown) : '—'}
          </SelectValue>
        </SelectTrigger>
        <SelectContent align="start" className="min-w-28">
          <SelectItem className="py-1 text-xs" value={EMPTY_SELECT_VALUE}>
            —
          </SelectItem>
          {field.options?.map((option) => (
            <SelectItem className="py-1 text-xs" key={option} value={option}>
              {formatOptionLabel(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  if (!editing) {
    return (
      <button
        aria-label={field.label ?? field.key}
        className={cn(
          controlClass,
          'inline-flex items-center whitespace-nowrap tabular-nums',
          !formattedShown && 'text-muted-foreground'
        )}
        data-slot="supertag-field"
        data-state={error ? 'invalid' : 'idle'}
        onClick={() => setEditing(true)}
        title={error}
        type="button"
      >
        {formattedShown || 'Empty'}
      </button>
    );
  }

  return (
    <input
      aria-label={field.label ?? field.key}
      autoFocus
      className={cn(
        controlClass,
        'w-28 border-ring ring-2 ring-ring/30 tabular-nums'
      )}
      data-slot="supertag-field"
      data-state={error ? 'invalid' : 'idle'}
      defaultValue={rawShown}
      inputMode={field.type === 'number' ? 'decimal' : undefined}
      onBlur={(event) => {
        setEditing(false);
        commit(parseFieldInput(field, event.target.value));
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') setEditing(false);
      }}
      placeholder="Empty"
      title={error}
      type={field.type === 'date' ? 'date' : 'text'}
    />
  );
}

export function SupertagPropertyBar({
  className,
  doc,
  onPatchProperty,
  onToggleTag,
  registry,
}: {
  className?: string;
  doc: SupertagDocumentRecord;
  onPatchProperty: (field: string, value: SupertagScalarValue) => void;
  onToggleTag: (tag: string, present: boolean) => void;
  registry: SupertagSchemaRegistry;
}) {
  const { onSelectTag } = React.useContext(SupertagsRuntimeContext);
  const effective = resolveEffectiveDocSchema(doc.supertags, registry);
  const directTags = new Set(doc.supertags);
  const allFields = Object.values(effective.fields);
  const ownFields = allFields.filter((field) =>
    directTags.has(field.definedOn)
  );
  const inheritedFields = allFields.filter(
    (field) => !directTags.has(field.definedOn)
  );
  const orderedFields = [...ownFields, ...inheritedFields];

  return (
    <div
      className={cn(
        'grid grid-cols-2 items-center gap-x-3 gap-y-1.5 text-xs sm:flex sm:flex-wrap',
        className
      )}
      data-slot="supertag-property-bar"
    >
      <div className="col-span-2 flex items-center gap-1 sm:col-span-1">
        {effective.supertags.map((tag) => (
          <SupertagInfoPopover
            key={tag}
            onSelectTag={onSelectTag}
            registry={registry}
            tag={tag}
          >
            <button
              className="inline-flex cursor-pointer items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
              type="button"
            >
              <SupertagPill registry={registry} tag={tag} />
            </button>
          </SupertagInfoPopover>
        ))}
        <Popover>
          <PopoverTrigger
            aria-label="Add or remove supertags"
            className="inline-flex h-5 items-center gap-0.5 rounded-md px-1 font-mono text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <PlusIcon className="size-3" />
            #tag
          </PopoverTrigger>
          <PopoverContent align="start" className="w-48 p-1">
            {Object.keys(registry.schemas)
              .sort()
              .map((tag) => {
                const present = effective.supertags.includes(tag);
                return (
                  <button
                    className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs outline-none hover:bg-accent focus-visible:bg-accent"
                    data-state={present ? 'checked' : 'unchecked'}
                    key={tag}
                    onClick={() => onToggleTag(tag, !present)}
                    type="button"
                  >
                    <CheckIcon
                      className={cn('size-3.5', !present && 'invisible')}
                    />
                    <SupertagPill registry={registry} tag={tag} />
                  </button>
                );
              })}
          </PopoverContent>
        </Popover>
      </div>

      {orderedFields.map((field, index) => {
        const inherited = !directTags.has(field.definedOn);
        const firstInherited =
          inherited && ownFields.length > 0 && index === ownFields.length;
        return (
          <React.Fragment key={field.key}>
            {firstInherited && (
              <span
                aria-hidden="true"
                className="hidden h-3.5 w-px bg-border sm:-ms-1.5 sm:me-0.5 sm:inline-block"
              />
            )}
            <div
              className="flex items-center gap-1"
              title={
                inherited ? `Inherited from #${field.definedOn}` : undefined
              }
            >
              <span className="text-muted-foreground">
                {field.label ?? field.key}
              </span>
              <SupertagFieldControl
                doc={doc}
                field={field}
                onPatch={onPatchProperty}
                registry={registry}
              />
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}

const VIEW_TYPES: ReadonlyArray<{
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly value: 'board' | 'cards' | 'table';
}> = [
  { icon: <TableIcon className="size-3.5" />, label: 'Table', value: 'table' },
  {
    icon: <Columns3Icon className="size-3.5" />,
    label: 'Board',
    value: 'board',
  },
  {
    icon: <Grid2X2Icon className="size-3.5" />,
    label: 'Cards',
    value: 'cards',
  },
];

const DEFAULT_FILTER_TAGS: readonly string[] = [
  'entity',
  'deal',
  'project',
  'meeting',
];

const toBaseYaml = (spec: SupertagBaseViewSpec) =>
  [
    `name: ${spec.name}`,
    `viewType: ${spec.viewType}`,
    spec.filterTag ? `filterTag: ${spec.filterTag}` : '',
    spec.groupBy ? `groupBy: ${spec.groupBy}` : '',
    spec.sort ? `sort: ${spec.sort.field} ${spec.sort.direction}` : '',
    `columns: [${spec.columns.join(', ')}]`,
  ]
    .filter(Boolean)
    .join('\n');

function BaseSourcePopover({ spec }: { spec: SupertagBaseViewSpec }) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label="Show .base source"
        className="inline-flex h-7 items-center gap-1 rounded-md px-2 font-mono text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <BracesIcon className="size-3.5" />
        .base
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 max-w-[calc(100vw-2rem)] space-y-2 p-3 text-xs"
        side="top"
      >
        <div className="flex items-center justify-between">
          <span className="font-medium">workspace.base</span>
          <span className="font-mono text-xs text-muted-foreground">YAML</span>
        </div>
        <pre className="rounded-md bg-muted p-2.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
          {toBaseYaml(spec)}
        </pre>
      </PopoverContent>
    </Popover>
  );
}

const resolveColumnLabel = (
  registry: SupertagSchemaRegistry,
  column: string
) => {
  for (const schema of Object.values(registry.schemas)) {
    const match = schema.fields.find((field) => field.key === column);
    if (match?.label) return match.label;
  }
  return formatOptionLabel(column);
};

const CARD_VISIBLE_FIELDS = new Set([
  'owner',
  'priority',
  'amount',
  'budget',
  'date',
]);

const resolveViewPreset = (
  filterTag: string | undefined,
  spec: SupertagBaseViewSpec
): {
  readonly groupBy: string;
  readonly name: string;
  readonly sort?: SupertagBaseViewSpec['sort'];
} => {
  if (filterTag === 'deal') {
    return {
      groupBy: 'stage',
      name: 'Sales Pipeline',
      sort: { direction: 'desc', field: 'amount' },
    };
  }
  if (filterTag === 'project') {
    return {
      groupBy: 'status',
      name: 'Customer Projects',
      sort: { direction: 'desc', field: 'budget' },
    };
  }
  if (filterTag === 'meeting') {
    return {
      groupBy: 'status',
      name: 'Customer Syncs',
      sort: { direction: 'desc', field: 'date' },
    };
  }
  if (filterTag === 'entity') {
    return {
      groupBy: 'status',
      name: 'Workspace Objects',
      sort: { direction: 'desc', field: 'amount' },
    };
  }
  return {
    groupBy: spec.groupBy ?? 'status',
    name: spec.name,
    sort: spec.sort,
  };
};

const resolveGroupOptions = (
  registry: SupertagSchemaRegistry,
  groupBy: string
): readonly string[] => {
  for (const schema of Object.values(registry.schemas)) {
    const match = schema.fields.find((field) => field.key === groupBy);
    if (match?.options && match.options.length > 0) return match.options;
  }
  return [];
};

const sumNumericField = (
  rows: readonly SupertagDocumentRecord[],
  key: 'amount' | 'budget'
) =>
  rows.reduce((sum, row) => {
    const value = row.properties[key];
    return typeof value === 'number' ? sum + value : sum;
  }, 0);

const buildBoardColumns = (
  groups: ReadonlyArray<{
    readonly key: string;
    readonly rows: readonly SupertagDocumentRecord[];
  }>,
  registry: SupertagSchemaRegistry,
  groupBy: string
) => {
  const byKey = new Map(groups.map((group) => [group.key, group.rows]));
  const orderedKeys = resolveGroupOptions(registry, groupBy);
  const seen = new Set<string>();
  const out: Array<{
    readonly key: string;
    readonly rows: readonly SupertagDocumentRecord[];
  }> = [];

  for (const key of orderedKeys) {
    seen.add(key);
    out.push({ key, rows: byKey.get(key) ?? [] });
  }
  for (const group of groups) {
    if (!seen.has(group.key)) {
      out.push({ key: group.key, rows: group.rows });
    }
  }
  return out;
};

const renderCardMeta = (doc: SupertagDocumentRecord) => {
  const { amount, budget, date, owner, priority } = doc.properties;
  const primaryMetric =
    typeof amount === 'number'
      ? usdFormat.format(amount)
      : typeof budget === 'number'
        ? usdFormat.format(budget)
        : typeof date === 'string'
          ? date
          : null;

  return (
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span className="truncate">
        {typeof owner === 'string' ? owner : '—'}
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        {typeof priority === 'string' && (
          <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">
            {priority}
          </span>
        )}
        {primaryMetric && (
          <span className="font-medium text-foreground tabular-nums">
            {primaryMetric}
          </span>
        )}
      </div>
    </div>
  );
};

export function SupertagBaseView({
  activeDocId,
  className,
  docs,
  filterTag: filterTagProp,
  onFilterTagChange,
  onOpenDoc,
  onPatchCell,
  registry,
  spec,
  tags = DEFAULT_FILTER_TAGS,
}: {
  activeDocId?: string;
  className?: string;
  docs: readonly SupertagDocumentRecord[];
  filterTag?: string;
  generatedColumns?: readonly SupertagGeneratedColumnSpec[];
  onFilterTagChange?: (tag: string) => void;
  onOpenDoc: (docId: string) => void;
  onPatchCell: (
    docId: string,
    field: string,
    value: SupertagScalarValue
  ) => void;
  registry: SupertagSchemaRegistry;
  spec: SupertagBaseViewSpec;
  tags?: readonly string[];
}) {
  const [viewOverride, setViewType] =
    React.useState<SupertagBaseViewSpec['viewType']>();
  const [localTag, setLocalTag] = React.useState<string>();
  const viewType = viewOverride ?? spec.viewType;
  const filterTag = filterTagProp ?? localTag ?? spec.filterTag;
  const setFilterTag = onFilterTagChange ?? setLocalTag;
  const preset = resolveViewPreset(filterTag, spec);
  const boardGroupBy = preset.groupBy;

  const liveSpec: SupertagBaseViewSpec = {
    ...spec,
    filterTag,
    groupBy: viewType === 'board' ? boardGroupBy : undefined,
    name: preset.name,
    sort: preset.sort,
    viewType,
  };
  const result = evaluateSupertagBaseView(liveSpec, docs, registry);
  const fieldsFor = (doc: SupertagDocumentRecord) =>
    resolveEffectiveDocSchema(doc.supertags, registry).fields;
  const columns = spec.columns.filter((column) =>
    result.rows.some((row) => fieldsFor(row)[column])
  );
  const visibleSpecColumns =
    viewType === 'table'
      ? columns
      : columns.filter((column) => CARD_VISIBLE_FIELDS.has(column));
  const displaySpec: SupertagBaseViewSpec = {
    ...liveSpec,
    columns:
      visibleSpecColumns.length > 0
        ? visibleSpecColumns
        : columns.length > 0
          ? columns
          : spec.columns,
  };
  const countFor = (tag: string) => {
    const family = new Set(expandSupertagDescendants(registry, tag));
    return docs.filter((doc) => doc.supertags.some((t) => family.has(t)))
      .length;
  };

  const boardColumns = buildBoardColumns(result.groups, registry, boardGroupBy);

  const openButton = (doc: SupertagDocumentRecord) => (
    <button
      className="truncate text-left font-medium text-foreground outline-none hover:underline focus-visible:underline"
      onClick={() => onOpenDoc(doc.docId)}
      type="button"
    >
      {doc.title}
    </button>
  );

  const subtotalField =
    filterTag === 'deal' ? 'amount' : filterTag === 'project' ? 'budget' : null;
  const showTagPills = filterTag === 'entity' || !filterTag;

  return (
    <section
      className={cn('flex min-h-0 flex-col text-sm', className)}
      data-slot="supertag-base-view"
      data-view={viewType}
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-1.5">
        {tags.map((tag) => (
          <button
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=on]:bg-accent data-[state=on]:font-medium data-[state=on]:text-foreground"
            data-state={filterTag === tag ? 'on' : 'off'}
            data-tag={tag}
            key={tag}
            onClick={() => setFilterTag(tag)}
            title={
              tag === 'entity' ? 'All workspace documents (#entity)' : undefined
            }
            type="button"
          >
            <span className={tag === 'entity' ? undefined : 'font-mono'}>
              {tag === 'entity' ? 'All' : `#${tag}`}
            </span>
            <span className="text-muted-foreground tabular-nums">
              {countFor(tag)}
            </span>
          </button>
        ))}
        <div className="ms-auto flex items-center gap-0.5">
          {VIEW_TYPES.map(({ icon, label, value }) => (
            <button
              aria-label={`${label} view`}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=on]:bg-accent data-[state=on]:text-foreground"
              data-state={viewType === value ? 'on' : 'off'}
              key={value}
              onClick={() => setViewType(value)}
              title={label}
              type="button"
            >
              {icon}
            </button>
          ))}
          <BaseSourcePopover spec={displaySpec} />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {viewType === 'table' && (
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-background text-muted-foreground">
              <tr className="border-b border-border">
                <th className="px-2.5 py-1.5 font-medium whitespace-nowrap sm:px-3">
                  Document
                </th>
                {columns.map((column) => (
                  <th
                    className="px-1.5 py-1.5 font-medium whitespace-nowrap"
                    key={column}
                  >
                    {resolveColumnLabel(registry, column)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row) => {
                const fields = fieldsFor(row);
                return (
                  <tr
                    className="border-b border-border last:border-0 data-[state=active]:bg-muted/50"
                    data-state={row.docId === activeDocId ? 'active' : 'idle'}
                    key={row.docId}
                  >
                    <td className="max-w-44 px-2.5 py-1.5 whitespace-nowrap sm:max-w-56 sm:px-3">
                      <div className="flex min-w-0 items-center gap-2">
                        {openButton(row)}
                        {showTagPills &&
                          row.supertags.map((tag) => (
                            <SupertagPill
                              className="shrink-0"
                              key={tag}
                              registry={registry}
                              tag={tag}
                            />
                          ))}
                      </div>
                    </td>
                    {columns.map((column) => {
                      const field = fields[column];
                      return (
                        <td className="py-1 whitespace-nowrap" key={column}>
                          {field ? (
                            <SupertagFieldControl
                              doc={row}
                              field={field}
                              onPatch={(key, value) =>
                                onPatchCell(row.docId, key, value)
                              }
                              registry={registry}
                            />
                          ) : (
                            <span className="px-1.5 text-muted-foreground/50">
                              —
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {viewType === 'board' && (
          <div className="flex min-w-full gap-3 p-3">
            {boardColumns.map((group) => {
              const subtotal = subtotalField
                ? sumNumericField(group.rows, subtotalField)
                : 0;
              return (
                <div
                  className="flex min-w-52 flex-1 flex-col gap-2"
                  key={group.key}
                >
                  <div className="flex items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-foreground">
                        {formatOptionLabel(group.key)}
                      </span>
                      <span className="text-muted-foreground tabular-nums">
                        {group.rows.length}
                      </span>
                    </div>
                    {subtotal > 0 && (
                      <span className="font-mono text-xs tabular-nums">
                        {usdCompactFormat.format(subtotal)}
                      </span>
                    )}
                  </div>
                  {group.rows.length > 0 ? (
                    group.rows.map((row) => (
                      <div
                        className="space-y-1.5 rounded-lg border border-border bg-background p-2.5 text-xs shadow-xs data-[state=active]:border-ring"
                        data-state={
                          row.docId === activeDocId ? 'active' : 'idle'
                        }
                        key={row.docId}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          {openButton(row)}
                          {showTagPills && row.supertags[0] && (
                            <SupertagPill
                              className="shrink-0"
                              registry={registry}
                              tag={row.supertags[0]}
                            />
                          )}
                        </div>
                        {renderCardMeta(row)}
                      </div>
                    ))
                  ) : (
                    <div className="rounded-lg border border-dashed border-border/80 px-2.5 py-4 text-center text-xs text-muted-foreground">
                      No {formatOptionLabel(group.key).toLowerCase()} items
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {viewType === 'cards' && (
          <div className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3">
            {result.rows.map((row) => (
              <div
                className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3 text-xs shadow-xs data-[state=active]:border-ring"
                data-state={row.docId === activeDocId ? 'active' : 'idle'}
                key={row.docId}
              >
                <div className="flex items-center justify-between gap-2">
                  {openButton(row)}
                  {showTagPills && row.supertags[0] && (
                    <SupertagPill
                      className="shrink-0"
                      registry={registry}
                      tag={row.supertags[0]}
                    />
                  )}
                </div>
                {renderCardMeta(row)}
              </div>
            ))}
          </div>
        )}

        {result.rows.length === 0 && viewType !== 'board' && (
          <p className="p-6 text-center text-xs text-muted-foreground">
            No #{filterTag} documents yet.
          </p>
        )}
      </div>
    </section>
  );
}
