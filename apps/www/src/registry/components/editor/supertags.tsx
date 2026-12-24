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
import type { EditorDocumentValue } from 'platejs';
import { recordGet } from 'platejs';
import {
  type EditorElementProps,
  EditorElement,
  toReactPlugin,
  useEditorReadOnly,
} from 'platejs/react';
import {
  type ResolvedSupertagField,
  type SupertagBaseViewSpec,
  type SupertagDocumentRecord,
  type SupertagGeneratedColumnSpec,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  type WorkspaceButtonAction,
  type WorkspaceButtonDefinition,
  compileSupertagBaseToShapeFilter,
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
} from 'platejs/workspace/supertags';
import * as React from 'react';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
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

const formatScalar = (value: SupertagScalarValue | undefined) => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'number') return numberFormat.format(value);
  if (Array.isArray(value)) return value.join(', ');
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

export function SupertagElement(
  props: EditorElementProps<typeof BaseSupertagPlugin>
) {
  const { onSelectTag, registry } = React.useContext(SupertagsRuntimeContext);
  const tag = normalizeSupertagId(props.element.tag) || props.element.tag;
  const schema = registry.schemas[tag];
  const resolved = resolveSupertagRegistry(registry).resolved[tag];

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="mx-0.5 inline-block align-baseline"
    >
      <Popover>
        <PopoverTrigger
          className="cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
        >
          <SupertagPill registry={registry} tag={tag} />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-3 text-xs">
          <div className="flex items-center gap-2">
            <SupertagPill registry={registry} tag={tag} />
            <span className="font-medium">
              {schema?.label ?? 'Unknown tag'}
            </span>
          </div>
          {schema?.description && (
            <p className="mt-2 text-muted-foreground">{schema.description}</p>
          )}
          <div className="mt-3 text-[11px] font-medium text-muted-foreground uppercase">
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
            <p className="mt-2 text-muted-foreground">
              {Object.keys(resolved.fields).join(' · ')}
            </p>
          )}
          {onSelectTag && (
            <button
              className="mt-3 text-xs font-medium text-foreground underline-offset-2 hover:underline"
              onClick={() => onSelectTag(tag)}
              type="button"
            >
              Show all #{tag} in .base
            </button>
          )}
        </PopoverContent>
      </Popover>
    </EditorElement>
  );
}

export function InlineFormulaElement(
  props: EditorElementProps<typeof BaseInlineFormulaPlugin>
) {
  const { activeDocId, docs, registry } = React.useContext(
    SupertagsRuntimeContext
  );
  const { expression } = props.element;
  const currentDoc = docs.find((doc) => doc.docId === activeDocId);
  const result = evaluateInlineFormula(expression, {
    currentDoc,
    docs,
    registry,
  });
  const display = result.ok
    ? typeof result.value === 'number'
      ? numberFormat.format(result.value)
      : result.formatted || '—'
    : 'error';

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="mx-0.5 inline-block align-baseline"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className={cn(
              'inline-flex h-5 items-center gap-1 rounded-md bg-muted px-1.5 font-mono text-xs tabular-nums',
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

export function ActionButtonElement(
  props: EditorElementProps<typeof BaseActionButtonPlugin>
) {
  const { activeDocId, docs, onRunButton, registry } = React.useContext(
    SupertagsRuntimeContext
  );
  const readOnly = useEditorReadOnly();
  const { action, buttonId, disableIf, label } = props.element;
  const currentDoc = docs.find((doc) => doc.docId === activeDocId);
  const button: WorkspaceButtonDefinition | null = isButtonAction(action)
    ? { action, disableIf, id: buttonId, label }
    : null;
  const state = button
    ? evaluateWorkspaceButtonDisabled(button, { currentDoc, docs, registry })
    : { disabled: true };
  const disabled = readOnly || state.disabled || !currentDoc;

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="mx-0.5 inline-block align-baseline"
    >
      <button
        className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs font-medium shadow-xs transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50 disabled:hover:bg-background"
        data-slot="action-button"
        data-state={disabled ? 'disabled' : 'ready'}
        disabled={disabled}
        onClick={() => {
          if (button && currentDoc) onRunButton?.(button, currentDoc.docId);
        }}
        title={disableIf ? `Disabled when ${disableIf}` : undefined}
        type="button"
      >
        {disabled && !readOnly && <CheckIcon className="size-3" />}
        {label}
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
  body = ''
): EditorDocumentValue {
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

export const SupertagPlugin = toReactPlugin(BaseSupertagPlugin);
export const InlineFormulaPlugin = toReactPlugin(BaseInlineFormulaPlugin);
export const ActionButtonPlugin = toReactPlugin(BaseActionButtonPlugin);

export const SupertagsKit = [
  SupertagPlugin.configure({ component: SupertagElement }),
  InlineFormulaPlugin.configure({ component: InlineFormulaElement }),
  ActionButtonPlugin.configure({ component: ActionButtonElement }),
];

const parseFieldInput = (
  field: ResolvedSupertagField,
  raw: string
): SupertagScalarValue => {
  if (raw.trim() === '') return null;
  if (field.type === 'number') {
    const parsed = Number(raw.replaceAll(',', ''));
    return Number.isFinite(parsed) ? parsed : raw;
  }
  return raw.trim();
};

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
  const value = Object.hasOwn(doc.properties, field.key)
    ? doc.properties[field.key]
    : (field.defaultValue ?? null);
  const shown = value === null || value === undefined ? '' : String(value);

  if (field.locked) {
    return (
      <span
        className="inline-flex h-6 items-center gap-1 px-1.5 text-xs text-muted-foreground tabular-nums"
        data-slot="supertag-field"
        data-state="locked"
        title={`Locked by #${field.definedOn}`}
      >
        {formatScalar(value)}
        <LockIcon className="size-3" />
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
    'h-6 min-w-0 rounded-md border border-transparent bg-transparent px-1.5 text-xs text-foreground outline-none hover:border-border focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 data-[state=invalid]:border-destructive';

  if (field.type === 'select') {
    return (
      <select
        aria-label={field.label ?? field.key}
        className={cn(controlClass, 'cursor-pointer pe-1')}
        data-slot="supertag-field"
        data-state={error ? 'invalid' : 'idle'}
        onChange={(event) => commit(event.target.value || null)}
        value={shown}
      >
        <option value="">—</option>
        {field.options?.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }

  return (
    <input
      aria-label={field.label ?? field.key}
      className={cn(controlClass, 'w-28 tabular-nums')}
      data-slot="supertag-field"
      data-state={error ? 'invalid' : 'idle'}
      defaultValue={shown}
      inputMode={field.type === 'number' ? 'decimal' : undefined}
      key={shown}
      onBlur={(event) => commit(parseFieldInput(field, event.target.value))}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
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
  const effective = resolveEffectiveDocSchema(doc.supertags, registry);
  const fields = Object.values(effective.fields);

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs',
        className
      )}
      data-slot="supertag-property-bar"
    >
      <div className="flex items-center gap-1">
        {effective.supertags.map((tag) => (
          <SupertagPill key={tag} registry={registry} tag={tag} />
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
      {fields.map((field) => (
        <label className="flex items-center gap-0.5" key={field.key}>
          <span className="text-muted-foreground">
            {field.label ?? field.key}
          </span>
          <SupertagFieldControl
            doc={doc}
            field={field}
            onPatch={onPatchProperty}
            registry={registry}
          />
        </label>
      ))}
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

const SQL_TYPES = { boolean: 'INTEGER', number: 'REAL', text: 'TEXT' } as const;
const NO_GENERATED_COLUMNS: readonly SupertagGeneratedColumnSpec[] = [];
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

function BaseSourcePopover({
  generatedColumns,
  registry,
  spec,
}: {
  generatedColumns: readonly SupertagGeneratedColumnSpec[];
  registry: SupertagSchemaRegistry;
  spec: SupertagBaseViewSpec;
}) {
  const compiled = compileSupertagBaseToShapeFilter(spec, registry);
  const block =
    'overflow-x-auto rounded-md bg-muted p-2 font-mono text-[11px] leading-relaxed whitespace-pre';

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
        className="w-96 max-w-[calc(100vw-2rem)] space-y-2 p-3 text-xs"
      >
        <div className="font-medium">workspace.base</div>
        <pre className={block}>{toBaseYaml(spec)}</pre>
        <div className="font-medium">
          ShapeFilter ·{' '}
          {compiled.ok ? `${compiled.nodeCount} nodes` : compiled.error}
        </div>
        <pre className={cn(block, 'max-h-40')}>
          {JSON.stringify(compiled.filter ?? null, null, 2)}
        </pre>
        <div className="font-medium">SQLite JSON1 generated columns</div>
        <pre className={cn(block, 'max-h-32')}>
          {generatedColumns
            .map(
              (column) =>
                `${column.name} ${
                  SQL_TYPES[column.type]
                } AS (json_extract(properties, '$.${column.path.replace(
                  /^properties\./,
                  ''
                )}')) ${(column.storage ?? 'virtual').toUpperCase()}`
            )
            .join('\n')}
        </pre>
      </PopoverContent>
    </Popover>
  );
}

export function SupertagBaseView({
  activeDocId,
  className,
  docs,
  filterTag: filterTagProp,
  generatedColumns = NO_GENERATED_COLUMNS,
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

  const liveSpec: SupertagBaseViewSpec = {
    ...spec,
    filterTag,
    ...(viewType === 'board' ? { groupBy: spec.groupBy ?? 'status' } : {}),
    viewType,
  };
  const result = evaluateSupertagBaseView(liveSpec, docs, registry);
  const fieldsFor = (doc: SupertagDocumentRecord) =>
    resolveEffectiveDocSchema(doc.supertags, registry).fields;
  const columns = spec.columns.filter((column) =>
    result.rows.some((row) => fieldsFor(row)[column])
  );
  const countFor = (tag: string) => {
    const family = new Set(expandSupertagDescendants(registry, tag));
    return docs.filter((doc) => doc.supertags.some((t) => family.has(t)))
      .length;
  };

  const openButton = (doc: SupertagDocumentRecord) => (
    <button
      className="truncate text-left font-medium text-foreground outline-none hover:underline focus-visible:underline"
      onClick={() => onOpenDoc(doc.docId)}
      type="button"
    >
      {doc.title}
    </button>
  );

  const summaryLine = (doc: SupertagDocumentRecord) =>
    columns
      .filter((column) => fieldsFor(doc)[column])
      .slice(0, 3)
      .map((column) =>
        formatScalar(
          doc.properties[column] ?? fieldsFor(doc)[column]?.defaultValue
        )
      )
      .join(' · ');

  return (
    <section
      className={cn('flex min-h-0 flex-col text-sm', className)}
      data-slot="supertag-base-view"
      data-view={viewType}
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-1.5">
        {tags.map((tag) => (
          <button
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 font-mono text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=on]:bg-accent data-[state=on]:text-foreground"
            data-state={filterTag === tag ? 'on' : 'off'}
            key={tag}
            onClick={() => setFilterTag(tag)}
            type="button"
          >
            #{tag}
            <span className="tabular-nums opacity-60">{countFor(tag)}</span>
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
          <BaseSourcePopover
            generatedColumns={generatedColumns}
            registry={registry}
            spec={liveSpec}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {viewType === 'table' && (
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 bg-background text-muted-foreground">
              <tr className="border-b border-border">
                <th className="px-3 py-1.5 font-medium">Document</th>
                {columns.map((column) => (
                  <th className="px-1.5 py-1.5 font-medium" key={column}>
                    {column}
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
                    <td className="max-w-56 px-3 py-1">
                      <div className="flex min-w-0 items-center gap-2">
                        {openButton(row)}
                        {row.supertags.map((tag) => (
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
                        <td className="py-1" key={column}>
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
          <div className="flex gap-3 p-3">
            {result.groups.map((group) => (
              <div className="w-56 shrink-0 space-y-2" key={group.key}>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="font-medium capitalize">{group.key}</span>
                  <span className="tabular-nums">{group.rows.length}</span>
                </div>
                {group.rows.map((row) => (
                  <div
                    className="space-y-1 rounded-lg border border-border bg-background p-2.5 text-xs shadow-xs data-[state=active]:border-ring"
                    data-state={row.docId === activeDocId ? 'active' : 'idle'}
                    key={row.docId}
                  >
                    {openButton(row)}
                    <div className="truncate text-muted-foreground">
                      {summaryLine(row)}
                    </div>
                  </div>
                ))}
              </div>
            ))}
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
                {openButton(row)}
                <div className="flex flex-wrap gap-1">
                  {row.supertags.map((tag) => (
                    <SupertagPill key={tag} registry={registry} tag={tag} />
                  ))}
                </div>
                <div className="truncate text-muted-foreground">
                  {summaryLine(row)}
                </div>
              </div>
            ))}
          </div>
        )}

        {result.rows.length === 0 && (
          <p className="p-6 text-center text-xs text-muted-foreground">
            No #{filterTag} documents yet.
          </p>
        )}
      </div>
    </section>
  );
}
