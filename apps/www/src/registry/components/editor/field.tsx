'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  PlusIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import { getPluginStore } from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  FIELD_TESTS,
  fillsField,
  fitsField,
  type FieldCondition,
  type FieldConditionTest,
  type FieldElement as FieldElementNode,
  type FieldKind,
  type FieldOption,
  type FieldPatch,
  type FieldProblem,
  type FieldSettings,
  type FieldTest,
  type FieldValue,
  fieldList,
  fieldRead,
  fieldUpdate,
  fieldConditionTargets,
} from 'platejs/field';
import { FieldPlugin, useFieldRead } from 'platejs/field/react';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import { inlineSuggestionVariants } from '@/registry/lib/inline-suggestion';

import { formatWordFieldFallback } from './word-field-format';

// Dimmed text on a suggestion's tint falls below 4.5:1, so it stays opaque there.
const CHIP_NOTE = 'text-xs opacity-70 [[data-suggestion]>*>&]:opacity-100';
// A suggestion's mark colors the chip, so its parts inherit that color there.
const IN_SUGGESTION = '[[data-suggestion]>*>&]:text-current';

const KINDS: Record<FieldKind, string> = {
  checkbox: 'Checkbox',
  choice: 'Choice',
  date: 'Date',
  initials: 'Initials',
  multiple: 'Multiple choice',
  number: 'Number',
  signature: 'Signature',
  text: 'Text',
};
const TEST_LABELS: Record<FieldTest, string> = {
  above: 'is above',
  below: 'is below',
  blank: 'is blank',
  equals: 'is',
  filled: 'is filled',
  includes: 'includes',
  'not-equals': 'is not',
  'not-includes': 'does not include',
};
const PROBLEMS: Record<FieldProblem, string> = {
  'answer-conflict': 'The fields of its name hold different answers.',
  'condition-loop': 'Its condition leads back to this field.',
  'invalid-value': 'A setting or value does not fit this field.',
  'missing-target': 'The field its condition names is gone.',
  'name-conflict':
    'The fields of its name differ in kind, options, counts or condition.',
  'unsupported-test': 'Its condition does not fit the field it names.',
};
const RULE_PROBLEMS: Record<
  'invalid-value' | 'missing-target' | 'unsupported-test',
  string
> = {
  'invalid-value': 'This value does not fit the field it names.',
  'missing-target': 'The field this rule names is gone.',
  'unsupported-test': 'This test does not fit the field it names.',
};

const isKind = (value: string): value is FieldKind =>
  Object.hasOwn(KINDS, value);
const isTest = (value: string): value is FieldTest =>
  Object.hasOwn(TEST_LABELS, value);
const needsValue = (test: FieldTest) => test !== 'filled' && test !== 'blank';
const ALWAYS_OPTION = '__always__';
type ScalarFieldValue = boolean | number | string;

const firstValue = ({
  kind,
  options,
}: FieldSettings): ScalarFieldValue | undefined =>
  ({
    checkbox: true,
    choice: options?.[0]?.value,
    date: new Date().toISOString().slice(0, 10),
    initials: undefined,
    multiple: options?.[0]?.value,
    number: 0,
    signature: undefined,
    text: '',
  })[kind];
const fillableTests = (target: FieldSettings) =>
  FIELD_TESTS[target.kind].filter(
    (test) => !needsValue(test) || firstValue(target) !== undefined
  );
const fitsRuleValue = (
  target: FieldSettings,
  test: FieldTest,
  value: ScalarFieldValue | undefined
) =>
  test === 'includes' || test === 'not-includes'
    ? typeof value === 'string' &&
      (target.options ?? []).some((option) => option.value === value)
    : fitsField(target, value);

const isConditionList = (
  condition: FieldCondition
): condition is
  | Readonly<{ all: readonly FieldConditionTest[] }>
  | Readonly<{ any: readonly FieldConditionTest[] }> =>
  Object.hasOwn(condition, 'all') || Object.hasOwn(condition, 'any');

const conditionOn = (
  ref: string,
  target: FieldSettings,
  test = fillableTests(target)[0],
  value?: ScalarFieldValue
): FieldConditionTest => ({
  ref,
  test,
  ...(needsValue(test) ? { value: value ?? firstValue(target) } : {}),
});

const keepExtra = (
  kept: FieldConditionTest | undefined,
  next: FieldConditionTest
): FieldConditionTest => {
  if (!kept) return next;

  return {
    ...Object.fromEntries(
      Object.entries(kept).filter(
        ([key]) => key !== 'ref' && key !== 'test' && key !== 'value'
      )
    ),
    ...next,
  };
};

type FieldNode = FieldElementNode;

const TypedFieldPlugin = FieldPlugin as typeof FieldPlugin & {
  readonly __store?: Readonly<{ fillRole?: string | null }>;
};

const readFillRole = (editor: ReturnType<typeof useEditor>): string | null =>
  getPluginStore(editor, TypedFieldPlugin).get().fillRole ?? null;

const openSettingsGuards = new WeakMap<
  ReturnType<typeof useEditor>,
  { close: () => boolean; fieldId: string }
>();

export const closeFieldSettings = (editor: ReturnType<typeof useEditor>) =>
  openSettingsGuards.get(editor)?.close() ?? true;

type FieldChipHandle = Readonly<{
  canFill: () => boolean;
  focus: (options?: { open?: boolean }) => void;
}>;

const fieldChipHandles = new WeakMap<
  ReturnType<typeof useEditor>,
  Map<string, FieldChipHandle>
>();

export const focusField = (
  editor: ReturnType<typeof useEditor>,
  fieldId: string,
  options?: { open?: boolean }
) => {
  const handle = fieldChipHandles.get(editor)?.get(fieldId);

  if (!handle) return false;

  handle.focus(options);

  return true;
};

const fillableFieldIdsFrom = (
  editor: ReturnType<typeof useEditor>,
  fields: ReturnType<typeof fieldList>
) => {
  const fillRole = readFillRole(editor);

  if (fillRole === null) return [];

  const handles = fieldChipHandles.get(editor);

  if (!handles) return [];

  return fields
    .filter(
      ({ applies, fieldId, node }) =>
        node.role === fillRole &&
        handles.get(fieldId)?.canFill() === true &&
        (applies !== false || fillsField(node, node.value))
    )
    .map(({ fieldId }) => fieldId);
};

const adjacentFillFieldIdFrom = (
  fields: ReadonlyArray<Readonly<{ fieldId: string }>>,
  fillableIds: readonly string[],
  currentFieldId: string,
  direction: -1 | 1
) => {
  const currentIndex = fillableIds.indexOf(currentFieldId);

  if (currentIndex !== -1) {
    return fillableIds[currentIndex + direction] ?? null;
  }

  const valid = new Set(fillableIds);
  const start = fields.findIndex(({ fieldId }) => fieldId === currentFieldId);

  if (start === -1) return null;

  for (
    let index = start + direction;
    index >= 0 && index < fields.length;
    index += direction
  ) {
    if (valid.has(fields[index].fieldId)) return fields[index].fieldId;
  }

  return null;
};

const adjacentFillFieldId = (
  editor: ReturnType<typeof useEditor>,
  currentFieldId: string,
  direction: -1 | 1
) => {
  const fields = fieldList(editor);

  return adjacentFillFieldIdFrom(
    fields,
    fillableFieldIdsFrom(editor, fields),
    currentFieldId,
    direction
  );
};

export const focusNextRequiredField = (
  editor: ReturnType<typeof useEditor>
) => {
  const fillRole = readFillRole(editor);

  if (fillRole === null) return null;

  const handles = fieldChipHandles.get(editor);

  if (!handles) return null;

  const target = fieldList(editor).find(
    ({ applies, fieldId, node }) =>
      node.role === fillRole &&
      node.required === true &&
      applies === true &&
      !fillsField(node, node.value) &&
      handles.get(fieldId)?.canFill() === true
  );

  if (!target) return null;

  focusField(editor, target.fieldId, { open: true });

  return target.fieldId;
};

const optionLabel = (option: FieldOption, index: number) =>
  option.label.trim().length > 0 ? option.label : `Option ${index + 1}`;

const labelForOption = (
  options: readonly FieldOption[] | undefined,
  entry: unknown
) => {
  if (!options) return undefined;

  const index = options.findIndex((option) => option.value === entry);

  return index === -1 ? undefined : optionLabel(options[index], index);
};

// A stored selection can be a new array, and the field plugin counts two
// selections of the same options in any order as one answer.
const sameFieldValue = (left?: FieldValue, right?: FieldValue) => {
  if (!Array.isArray(left) || !Array.isArray(right)) {
    return Object.is(left, right);
  }
  if (left.length !== right.length) return false;

  const counts = new Map<string, number>();

  for (const entry of left) {
    counts.set(entry, (counts.get(entry) ?? 0) + 1);
  }
  for (const entry of right) {
    const count = counts.get(entry);

    if (!count) return false;
    if (count === 1) counts.delete(entry);
    else counts.set(entry, count - 1);
  }

  return counts.size === 0;
};

const countHint = ({ max, min, required }: FieldNode) => {
  const least = min ?? (required ? 1 : undefined);

  if (least === undefined) {
    return max === undefined ? undefined : `Pick up to ${max}`;
  }
  if (max !== undefined && least > max) return undefined;

  const range =
    max === undefined
      ? `at least ${least}`
      : least === max
        ? `exactly ${max}`
        : `${least} to ${max}`;

  return required ? `Pick ${range}` : `Leave blank, or pick ${range}`;
};

const saveAnswer = (
  editor: ReturnType<typeof useEditor>,
  fieldId: string,
  value?: FieldValue
) =>
  editor.update((tx) => {
    fieldUpdate(tx, fieldId, { value });

    return true;
  }) && sameFieldValue(fieldRead(editor, fieldId)?.node.value, value);

const describeWordField = (instruction: string, keyword: string): string => {
  if (keyword === 'PAGE') return 'Page number (updates per page)';
  if (keyword === 'NUMPAGES') return 'Total pages (updates automatically)';

  return `Dynamic field: ${instruction}`;
};

const readEnclosingPageMetrics = (
  node: HTMLElement | null
): { page?: number | null; pageCount?: number } => {
  if (!node) return {};

  const story = node.closest<HTMLElement>(
    '[data-slot="page-chrome-story-editor"]'
  );
  const hiddenOnPage = story?.dataset.pageNumberHidden === 'true';
  const rawStoryPage = story?.dataset.pageNumber;
  const storyPage =
    rawStoryPage !== undefined && rawStoryPage !== ''
      ? Number(rawStoryPage)
      : Number.NaN;
  const storyCount = Number(story?.dataset.pageCount);
  let page: number | null | undefined = hiddenOnPage
    ? null
    : Number.isInteger(storyPage) && storyPage >= 0
      ? storyPage
      : undefined;
  let pageCount =
    Number.isInteger(storyCount) && storyCount > 0 ? storyCount : undefined;

  if (page === undefined) {
    const band = node.closest<HTMLElement>(
      '[data-editor-page-header], [data-editor-page-footer]'
    );
    const rawIndex =
      band?.getAttribute('data-editor-page-header') ??
      band?.getAttribute('data-editor-page-footer');
    const parsedIndex =
      rawIndex === null || rawIndex === undefined
        ? Number.NaN
        : Number(rawIndex);
    if (Number.isInteger(parsedIndex) && parsedIndex >= 0) {
      page = parsedIndex + 1;
    }
  }

  if (pageCount === undefined) {
    const surface = node.closest<HTMLElement>(
      '[data-editor-pagination-surface]'
    );
    const surfaces = surface?.querySelectorAll(
      '[data-editor-page-surface="true"]'
    ).length;
    if (surfaces && surfaces > 0) {
      pageCount = surfaces;
    }
  }

  return { page, pageCount };
};

function WordFieldElement({
  instruction,
  ...props
}: EditorElementProps<FieldNode> & { instruction: string }) {
  const { element } = props;
  const keyword = instruction.split(/\s+/u, 1)[0]?.toUpperCase() ?? '';
  const isPageMetric = keyword === 'PAGE' || keyword === 'NUMPAGES';
  const chipRef = React.useRef<HTMLSpanElement>(null);
  const [metrics, setMetrics] = React.useState<{
    page?: number | null;
    pageCount?: number;
  }>({});

  React.useLayoutEffect(() => {
    if (!isPageMetric) return undefined;

    const sync = () => {
      const next = readEnclosingPageMetrics(chipRef.current);
      setMetrics((prev) =>
        prev.page === next.page && prev.pageCount === next.pageCount
          ? prev
          : next
      );
    };

    sync();

    const story = chipRef.current?.closest<HTMLElement>(
      '[data-slot="page-chrome-story-editor"]'
    );
    if (!story || typeof MutationObserver === 'undefined') return undefined;

    const observer = new MutationObserver(sync);
    observer.observe(story, {
      attributeFilter: [
        'data-page-count',
        'data-page-number',
        'data-page-number-hidden',
      ],
      attributes: true,
    });

    return () => observer.disconnect();
  }, [instruction, isPageMetric]);

  const hiddenFirstPage = keyword === 'PAGE' && metrics.page === null;
  const liveValue = hiddenFirstPage
    ? '—'
    : keyword === 'PAGE' && metrics.page !== undefined
      ? String(metrics.page)
      : keyword === 'NUMPAGES' && metrics.pageCount !== undefined
        ? String(metrics.pageCount)
        : undefined;
  const shown =
    liveValue ?? formatWordFieldFallback(instruction, keyword, element.value);
  const description = hiddenFirstPage
    ? 'Page number (hidden on first page)'
    : describeWordField(instruction, keyword);

  return (
    <EditorElement
      {...props}
      as="span"
      contentEditable={false}
      className="inline-block"
    >
      <span
        aria-label={description}
        className={cn(
          'inline-flex items-baseline rounded-sm bg-muted/80 px-1 font-medium text-foreground tabular-nums select-none',
          inlineSuggestionVariants({ on: 'parent' })
        )}
        data-slot="word-field"
        data-word-instruction={keyword}
        ref={chipRef}
        title={description}
      >
        {shown}
      </span>
      {props.children}
    </EditorElement>
  );
}

export type FieldElementProps = EditorElementProps<FieldNode> & {
  answerPopoverClassName?:
    | string
    | ((element: FieldNode) => string | undefined);
  formatRole?: (
    role: string,
    context: { filling: boolean; ownField: boolean }
  ) => React.ReactNode | null | undefined;
  formatValue?: (element: FieldNode) => string | undefined;
  renderFieldInput?: (context: {
    clear: () => void;
    element: FieldNode;
    onChange: (value?: FieldValue) => void;
    onClose: () => void;
    onKeyDown: (event: React.KeyboardEvent) => void;
    value: FieldValue | undefined;
  }) => React.ReactNode | undefined;
  renderFieldValue?: (element: FieldNode) => React.ReactNode | undefined;
};

export function FieldElement({
  answerPopoverClassName,
  formatRole,
  formatValue,
  renderFieldInput,
  renderFieldValue,
  ...props
}: FieldElementProps) {
  const wordInstruction = props.element.wordInstruction?.trim();

  if (wordInstruction) {
    return <WordFieldElement {...props} instruction={wordInstruction} />;
  }

  return (
    <FormFieldElement
      {...props}
      answerPopoverClassName={answerPopoverClassName}
      formatRole={formatRole}
      formatValue={formatValue}
      renderFieldInput={renderFieldInput}
      renderFieldValue={renderFieldValue}
    />
  );
}

function FormFieldElement({
  answerPopoverClassName,
  formatRole,
  formatValue,
  renderFieldInput,
  renderFieldValue,
  ...props
}: FieldElementProps) {
  const { element } = props;
  const editor = useEditor();
  const modelEditor = useEditor();
  const readOnly = useEditorReadOnly();
  const fillRole =
    usePluginStore(TypedFieldPlugin, (state) => state.fillRole ?? null) ?? null;
  const field = useFieldRead(element.fieldId);
  const problems = field?.problems ?? [];
  const skipped = field?.applies === false;
  const warning = problems.map((problem) => PROBLEMS[problem]).join(' ');
  const filling = fillRole !== null;
  const ownField = element.role === fillRole;
  const locked = field?.locked ?? false;
  const waitsForReview =
    (ownField || (!filling && locked)) && (field?.waitsForReview ?? false);
  const fills =
    (ownField || (!filling && locked)) && !readOnly && !waitsForReview;
  const toggles = fills && element.kind === 'checkbox';
  const ticked = element.value === true;
  const [refusedToggle, setRefusedToggle] = React.useState<{
    role: string | null;
    stored?: FieldValue;
  } | null>(null);

  if (
    refusedToggle &&
    (refusedToggle.role !== fillRole ||
      !sameFieldValue(refusedToggle.stored, element.value))
  ) {
    setRefusedToggle(null);
  }

  const answerElement = field?.node ?? element;
  const answer =
    formatValue?.(answerElement) ??
    (Array.isArray(answerElement.value)
      ? answerElement.value
          .map(
            (entry: string) =>
              labelForOption(answerElement.options, entry) ?? entry
          )
          .join(', ')
      : String(
          labelForOption(answerElement.options, answerElement.value) ??
            answerElement.value ??
            ''
        ));
  const beforeClose = React.useRef<() => 'refused' | 'written'>(null);
  const chipRef = React.useRef<HTMLButtonElement>(null);
  const formKind: 'answer' | 'settings' | null =
    fills && !toggles
      ? 'answer'
      : !filling && !locked && !readOnly
        ? 'settings'
        : null;

  const openAtPointerDownRef = React.useRef(false);
  const suppressCloseFocusRef = React.useRef(false);
  const [openAs, setOpenAs] = React.useState<{
    formKind: 'answer' | 'settings';
    role: string | null;
  } | null>(null);
  const open =
    formKind !== null &&
    openAs?.role === fillRole &&
    openAs?.formKind === formKind;

  if (openAs && !open) setOpenAs(null);

  const liveFillRef = React.useRef({ fillRole, fills, formKind, toggles });

  React.useLayoutEffect(() => {
    liveFillRef.current = { fillRole, fills, formKind, toggles };
  }, [fillRole, fills, formKind, toggles]);

  React.useEffect(() => {
    let handles = fieldChipHandles.get(modelEditor);

    if (!handles) {
      handles = new Map();
      fieldChipHandles.set(modelEditor, handles);
    }

    const handle: FieldChipHandle = {
      canFill: () => liveFillRef.current.fills,
      focus: (options) => {
        chipRef.current?.scrollIntoView?.({
          block: 'nearest',
          inline: 'nearest',
        });

        const {
          fillRole: role,
          formKind: kind,
          toggles: isToggle,
        } = liveFillRef.current;

        if (options?.open && kind === 'answer' && !isToggle) {
          suppressCloseFocusRef.current = false;
          setOpenAs({ formKind: 'answer', role });

          return;
        }

        chipRef.current?.focus();
      },
    };

    handles.set(element.fieldId, handle);

    return () => {
      if (handles.get(element.fieldId) === handle) {
        handles.delete(element.fieldId);
      }
    };
  }, [element.fieldId, modelEditor]);

  const stepFromAnswer = (direction: -1 | 1) => {
    const nextId = adjacentFillFieldId(modelEditor, element.fieldId, direction);

    if (!nextId) return false;

    suppressCloseFocusRef.current = true;
    setOpenAs(null);
    focusField(modelEditor, nextId, { open: true });

    return true;
  };

  const exitAnswerForTab = () => {
    suppressCloseFocusRef.current = true;
    chipRef.current?.focus();
    setOpenAs(null);
  };

  const form =
    formKind === 'answer' ? (
      <FieldAnswerForm
        element={element}
        filling={filling}
        renderFieldInput={renderFieldInput}
        onClose={() => setOpenAs(null)}
        onExitTab={exitAnswerForTab}
        onStep={filling ? stepFromAnswer : undefined}
      />
    ) : formKind === 'settings' ? (
      <FieldSettingsForm beforeClose={beforeClose} element={element} />
    ) : null;

  useYieldFloatingToolbar(open || filling);

  React.useEffect(() => {
    if (!open || formKind !== 'settings') return undefined;

    const guard = {
      close: () => {
        if (beforeClose.current?.() === 'refused') return false;

        suppressCloseFocusRef.current = true;
        setOpenAs(null);

        return true;
      },
      fieldId: element.fieldId,
    };

    openSettingsGuards.set(modelEditor, guard);

    return () => {
      if (openSettingsGuards.get(modelEditor) === guard) {
        openSettingsGuards.delete(modelEditor);
      }
    };
  }, [element.fieldId, formKind, modelEditor, open]);

  const showAnswer = filling || locked;
  const shownAnswer = showAnswer && element.kind !== 'checkbox' ? answer : '';
  const answered = fillsField(element, element.value);
  const customValue =
    showAnswer && answered ? renderFieldValue?.(element) : undefined;
  const formattedRole = formatRole?.(element.role, { filling, ownField });
  const roleBadge = formattedRole === undefined ? element.role : formattedRole;
  const resolvedAnswerPopoverClassName =
    typeof answerPopoverClassName === 'function'
      ? answerPopoverClassName(element)
      : answerPopoverClassName;
  const nonTabbableInFill = filling && (!fills || (skipped && !answered));
  const chipTitle = element.label
    ? `${element.label} (${element.role})`
    : element.role;
  const chip = {
    'aria-description': chipTitle,
    'aria-expanded': form ? open : undefined,
    'aria-haspopup': form ? ('dialog' as const) : undefined,
    className: cn(
      'inline-flex w-fit max-w-full min-w-0 items-baseline gap-1 overflow-hidden rounded-sm px-1 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50',
      fills
        ? 'bg-background text-foreground shadow-xs ring-1 ring-input ring-inset hover:bg-accent hover:ring-ring/60 data-[state=open]:ring-ring dark:bg-input/30 dark:hover:bg-input/50'
        : 'bg-muted text-muted-foreground',
      (form || toggles) && 'cursor-pointer',
      skipped && 'opacity-50 [[data-suggestion]>&]:opacity-100',
      inlineSuggestionVariants({ on: 'parent' })
    ),
    contentEditable: false,
    'data-field-id': element.fieldId,
    'data-state': open ? 'open' : 'closed',
    draggable: !readOnly && !filling && !locked && !open,
    onClick: (event: React.MouseEvent) => {
      if (toggles) {
        setRefusedToggle(
          saveAnswer(editor, element.fieldId, !ticked)
            ? null
            : { role: fillRole, stored: element.value }
        );

        return;
      }
      if (!formKind) return;

      const beganOpen =
        event.detail === 0 ? open : openAtPointerDownRef.current;

      event.preventDefault();

      if (beganOpen) {
        if (beforeClose.current?.() !== 'refused') setOpenAs(null);

        return;
      }
      if (formKind === 'settings') {
        const active = openSettingsGuards.get(modelEditor);

        if (active && active.fieldId !== element.fieldId && !active.close()) {
          return;
        }
      }

      suppressCloseFocusRef.current = false;
      setOpenAs({ formKind, role: fillRole });
    },
    onPointerDown: () => {
      openAtPointerDownRef.current = open;
    },
    tabIndex: nonTabbableInFill ? -1 : undefined,
    title: chipTitle,
  };
  const chipContent = (
    <>
      {showAnswer && element.kind === 'checkbox' && (
        <span
          aria-label={ticked ? 'Ticked' : 'Not ticked'}
          className="flex size-3 items-center justify-center self-center rounded-[3px] border border-current"
          role="img"
        >
          {ticked && <CheckIcon className="size-2.5" />}
        </span>
      )}
      {customValue !== undefined ? (
        <span className={cn('min-w-0 truncate text-foreground', IN_SUGGESTION)}>
          {customValue}
        </span>
      ) : shownAnswer ? (
        <span
          className={cn(
            'min-w-0 truncate text-foreground',
            (element.kind === 'signature' || element.kind === 'initials') &&
              'font-serif italic',
            IN_SUGGESTION
          )}
        >
          {shownAnswer}
        </span>
      ) : showAnswer && element.kind !== 'checkbox' ? (
        <span
          className={cn(
            'min-w-0 truncate text-muted-foreground',
            IN_SUGGESTION
          )}
        >
          {element.label}
        </span>
      ) : (
        <span className="min-w-0 truncate">{element.label}</span>
      )}
      {element.required &&
        (!filling || (ownField && !skipped && !answered)) && (
          <span className="shrink-0 text-destructive [[data-suggestion]>*>&]:text-current">
            *
          </span>
        )}
      {roleBadge !== null && (
        <span className={cn('shrink-0', CHIP_NOTE)}>{roleBadge}</span>
      )}
      {skipped && <span className={cn('shrink-0', CHIP_NOTE)}>skipped</span>}
      {waitsForReview && (
        <span className={cn('shrink-0', CHIP_NOTE)}>waits for review</span>
      )}
      {warning && (
        <span
          aria-label={warning}
          className="self-center text-destructive"
          data-slot="field-warning"
          role="img"
          title={warning}
        >
          <TriangleAlertIcon className="size-3" />
        </span>
      )}
    </>
  );

  return (
    <EditorElement
      {...props}
      className="inline-block max-w-full align-baseline"
      contentEditable={false}
    >
      <FloatingPopover
        open={open}
        onBeforeClose={() => beforeClose.current?.() !== 'refused'}
        onOpenChange={(nextOpen) =>
          setOpenAs(nextOpen && formKind ? { formKind, role: fillRole } : null)
        }
      >
        <FloatingPopoverAnchor
          element={
            <button {...chip} ref={chipRef} type="button">
              {chipContent}
            </button>
          }
        />
        {form !== null && (
          <FloatingPopoverContent
            className={cn(
              'max-h-[min(80vh,var(--floating-popover-available-height,80vh))] max-w-[calc(100vw-2rem)] overflow-y-auto',
              formKind === 'answer'
                ? (resolvedAnswerPopoverClassName ?? 'w-64')
                : 'w-[26rem]'
            )}
            onFinalFocus={(event) => {
              if (!suppressCloseFocusRef.current) return;

              suppressCloseFocusRef.current = false;
              event.preventDefault();
            }}
            onInitialFocus={() => {
              suppressCloseFocusRef.current = false;
            }}
          >
            {form}
          </FloatingPopoverContent>
        )}
      </FloatingPopover>
      {(ownField || (!filling && locked)) && element.kind === 'checkbox' && (
        <span className="text-xs text-muted-foreground" role="status">
          {refusedToggle && ' Not saved.'}
        </span>
      )}
      {props.children}
    </EditorElement>
  );
}

function FieldAnswerForm({
  element,
  filling,
  onClose,
  onExitTab,
  onStep,
  renderFieldInput,
}: {
  element: FieldNode;
  filling: boolean;
  onClose: () => void;
  onExitTab: () => void;
  onStep?: (direction: -1 | 1) => boolean;
  renderFieldInput?: FieldElementProps['renderFieldInput'];
}) {
  const editor = useEditor();
  const modelEditor = useEditor();
  const {
    fieldId,
    kind,
    label,
    max,
    name,
    options: rawOptions = [],
    role,
    value,
  } = element;
  const options: readonly FieldOption[] = rawOptions;
  const [refusal, setRefusal] = React.useState<{
    stored?: FieldValue;
  } | null>(null);

  if (refusal && !sameFieldValue(refusal.stored, value)) setRefusal(null);

  const setValue = (next?: FieldValue) =>
    setRefusal(saveAnswer(editor, fieldId, next) ? null : { stored: value });
  const selected = Array.isArray(value) ? value : [];
  const selectedSet = new Set(selected);
  const checkedCount = options.filter((entry) =>
    selectedSet.has(entry.value)
  ).length;
  const optionDisabled = (option: FieldOption) =>
    !selectedSet.has(option.value) && max !== undefined && checkedCount >= max;
  const firstEnabledOptionIndex = options.findIndex(
    (option) => !optionDisabled(option)
  );
  let lastEnabledOptionIndex = -1;

  for (let i = options.length - 1; i >= 0; i -= 1) {
    if (!optionDisabled(options[i])) {
      lastEnabledOptionIndex = i;
      break;
    }
  }
  const hint = countHint(element);
  const { hasNext, hasPrev, mirroredCount, requiredIndex, requiredTotal } =
    useEditorSelector(
      (innerEditor) => {
        const all = fieldList(innerEditor);
        const count =
          name === undefined
            ? 1
            : all.filter(
                (entry) => entry.node.role === role && entry.node.name === name
              ).length;
        const ids = filling ? fillableFieldIdsFrom(modelEditor, all) : [];
        const requiredKeys: string[] = [];

        if (filling) {
          for (const entry of all) {
            if (
              entry.node.role !== role ||
              !entry.node.required ||
              entry.applies !== true
            ) {
              continue;
            }
            const key = entry.node.name ?? entry.fieldId;

            if (!requiredKeys.includes(key)) requiredKeys.push(key);
          }
        }

        const ownKey = name ?? fieldId;

        return {
          hasNext:
            filling && adjacentFillFieldIdFrom(all, ids, fieldId, 1) !== null,
          hasPrev:
            filling && adjacentFillFieldIdFrom(all, ids, fieldId, -1) !== null,
          mirroredCount: count,
          requiredIndex: element.required ? requiredKeys.indexOf(ownKey) : -1,
          requiredTotal: requiredKeys.length,
        };
      },
      { dependsOn: 'document' }
    );
  const stepOrExitTab = (event: React.KeyboardEvent, direction: -1 | 1) => {
    if (!onStep) return;

    if (onStep(direction)) {
      event.preventDefault();

      return;
    }

    onExitTab();
  };
  const handleSingleInputKeyDown = (event: React.KeyboardEvent) => {
    if (isComposingKeyEvent(event)) return;

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();

      if (!onStep?.(1)) onClose();

      return;
    }

    // Native `<input type="date">` uses Tab to step across month/day/year segments.
    if (event.key === 'Tab' && kind !== 'date') {
      stepOrExitTab(event, event.shiftKey ? -1 : 1);
    }
  };
  const clearOnlyControl =
    kind === 'multiple' && firstEnabledOptionIndex === -1;
  const showNav = filling && (hasPrev || hasNext);
  const showFooter = mirroredCount > 1 || showNav;
  const customInput = renderFieldInput?.({
    clear: () => setValue(),
    element,
    onChange: setValue,
    onClose,
    onKeyDown: handleSingleInputKeyDown,
    value,
  });

  return (
    <div className="flex flex-col gap-1">
      {label && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <p
            aria-hidden="true"
            className="truncate font-medium"
            data-slot="field-answer-label"
          >
            {label}
            {element.required && <span className="text-destructive"> *</span>}
          </p>
          {requiredIndex !== -1 && requiredTotal > 0 && (
            <span className="shrink-0 tabular-nums">
              Required {requiredIndex + 1} of {requiredTotal}
            </span>
          )}
        </div>
      )}
      {customInput !== undefined ? (
        customInput
      ) : (
        <div
          className={cn(
            'flex gap-2',
            kind === 'multiple' ? 'items-start' : 'items-center'
          )}
        >
          {kind === 'multiple' ? (
            <div
              aria-describedby={hint ? `${fieldId}-count` : undefined}
              aria-label={label}
              className="flex flex-1 flex-col gap-2"
              role="group"
            >
              {hint && (
                <p
                  id={`${fieldId}-count`}
                  className="text-xs text-muted-foreground"
                >
                  {hint}
                </p>
              )}
              {options.map((option, index) => {
                const checked = selectedSet.has(option.value);

                return (
                  <div key={option.value} className="flex items-center gap-2">
                    <Checkbox
                      id={`${fieldId}-pick-${index}`}
                      checked={checked}
                      disabled={optionDisabled(option)}
                      onCheckedChange={(next) => {
                        const picked = options
                          .filter((entry) =>
                            entry === option
                              ? next === true
                              : selectedSet.has(entry.value)
                          )
                          .map((entry) => entry.value);

                        setValue(picked.length > 0 ? picked : undefined);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== 'Tab' || isComposingKeyEvent(event)) {
                          return;
                        }
                        if (
                          event.shiftKey &&
                          index === firstEnabledOptionIndex
                        ) {
                          stepOrExitTab(event, -1);
                        } else if (
                          !event.shiftKey &&
                          index === lastEnabledOptionIndex
                        ) {
                          stepOrExitTab(event, 1);
                        }
                      }}
                    />
                    <Label htmlFor={`${fieldId}-pick-${index}`}>
                      {optionLabel(option, index)}
                    </Label>
                  </div>
                );
              })}
            </div>
          ) : (
            <FieldValueInput
              kind={kind}
              label={label}
              options={options}
              value={typeof value === 'object' ? undefined : value}
              onChange={setValue}
              onKeyDown={handleSingleInputKeyDown}
            />
          )}
          <Button
            size="sm"
            tabIndex={
              filling && kind !== 'date' && !clearOnlyControl ? -1 : undefined
            }
            variant="ghost"
            onClick={() => setValue()}
            onKeyDown={(event) => {
              if (event.key !== 'Tab' || isComposingKeyEvent(event)) return;

              if (!event.shiftKey) {
                stepOrExitTab(event, 1);
              } else if (clearOnlyControl) {
                stepOrExitTab(event, -1);
              }
            }}
          >
            Clear
          </Button>
        </div>
      )}
      {showFooter && (
        <div className="flex items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
          <span className="truncate" data-slot="field-mirror-hint">
            {mirroredCount > 1 ? `Updates ${mirroredCount} fields` : ''}
          </span>
          {showNav && (
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                aria-label="Previous field"
                className="size-6"
                disabled={!hasPrev}
                size="icon-sm"
                tabIndex={-1}
                variant="ghost"
                onClick={() => onStep?.(-1)}
              >
                <ChevronUpIcon className="size-3.5" />
              </Button>
              <Button
                aria-label="Next field"
                className="size-6"
                disabled={!hasNext}
                size="icon-sm"
                tabIndex={-1}
                variant="ghost"
                onClick={() => onStep?.(1)}
              >
                <ChevronDownIcon className="size-3.5" />
              </Button>
            </div>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground" role="status">
        {refusal && 'Not saved.'}
      </p>
    </div>
  );
}

function FieldSettingsForm({
  beforeClose,
  element,
}: {
  beforeClose: React.Ref<() => 'refused' | 'written'>;
  element: FieldNode;
}) {
  const editor = useEditor();
  const {
    condition,
    fieldId,
    kind: rawKind,
    options: rawOptions = [],
  } = element;
  const kind = rawKind;
  const options: readonly FieldOption[] = rawOptions;
  const writeName = React.useRef<() => 'refused' | 'written'>(null);
  const writeCounts =
    React.useRef<(focusOnRefusal: boolean) => 'refused' | 'written'>(null);

  React.useImperativeHandle(beforeClose, () => () => {
    const nameResult = writeName.current?.() ?? 'written';
    const countsResult =
      kind === 'multiple'
        ? (writeCounts.current?.(nameResult !== 'refused') ?? 'written')
        : 'written';

    return nameResult === 'refused' || countsResult === 'refused'
      ? 'refused'
      : 'written';
  });

  const update = (patch: FieldPatch) =>
    editor.update((tx) => fieldUpdate(tx, fieldId, patch));
  const { fields, targetIds } = useEditorSelector(
    (innerEditor) => ({
      fields: fieldList(innerEditor),
      targetIds: fieldConditionTargets(innerEditor, fieldId),
    }),
    { dependsOn: ['document', 'document', 'configuration'] }
  );
  const byId = new Map<string, (typeof fields)[number]>();

  for (const entry of fields) {
    if (!byId.has(entry.fieldId)) byId.set(entry.fieldId, entry);
  }

  const choices = targetIds.flatMap((id) => byId.get(id) ?? []);
  const targets = fields.filter((entry) => entry.fieldId !== fieldId);
  const rules = condition
    ? isConditionList(condition)
      ? Object.hasOwn(condition, 'all')
        ? (condition as Readonly<{ all: readonly FieldConditionTest[] }>).all
        : (condition as Readonly<{ any: readonly FieldConditionTest[] }>).any
      : [condition]
    : [];
  const listed = rules.length > 1;
  const match = condition && Object.hasOwn(condition, 'any') ? 'any' : 'all';
  const writeRules = (next: readonly FieldConditionTest[], form = match) => {
    const rest =
      condition && isConditionList(condition)
        ? Object.fromEntries(
            Object.entries(condition).filter(
              ([key]) => key !== 'all' && key !== 'any'
            )
          )
        : {};

    update({
      condition:
        next.length > 1
          ? form === 'all'
            ? { ...rest, all: next }
            : { ...rest, any: next }
          : next[0],
    });
  };
  const addable = choices.filter((entry) => entry.fieldId !== fieldId);
  const unusedTarget = addable.find(
    (entry) => !rules.some((rule) => rule.ref === entry.fieldId)
  );
  const nextAddedRule = (): FieldConditionTest | undefined => {
    if (unusedTarget) {
      return conditionOn(unusedTarget.fieldId, unusedTarget.node);
    }

    const copied = rules.find(
      (rule) => rule.ref !== fieldId && byId.has(rule.ref)
    );

    if (copied) return copied;
    if (addable[0]) return conditionOn(addable[0].fieldId, addable[0].node);

    return undefined;
  };
  const canAddRule = addable.length > 0;
  const rows: ReadonlyArray<FieldConditionTest | undefined> =
    rules.length > 0 ? rules : [undefined];
  const targetLabel = (entry: (typeof choices)[number]) => {
    const named =
      entry.node.name === undefined
        ? entry.node.label
        : `${entry.node.label} (${entry.node.name})`;

    return entry.node.role === element.role
      ? named
      : `${named} · ${entry.node.role}`;
  };
  const targetSelect = (index: number, rule?: FieldConditionTest) => {
    const picked = rule && choices.find((entry) => entry.fieldId === rule.ref);

    return (
      <Select
        value={rule ? `#${rule.ref}` : ALWAYS_OPTION}
        onValueChange={(nextValue) => {
          if (nextValue == null) return;

          const entry = choices.find(
            (choice) => `#${choice.fieldId}` === nextValue
          );
          const next = entry && conditionOn(entry.fieldId, entry.node);

          if (!listed) {
            update({ condition: next ? keepExtra(rule, next) : undefined });
          } else if (next) {
            writeRules(
              rules.map((kept, at) =>
                at === index ? keepExtra(kept, next) : kept
              )
            );
          }
        }}
      >
        <SelectTrigger
          {...(listed
            ? { 'aria-label': `Rule ${index + 1} field` }
            : { id: `${fieldId}-condition` })}
          className="min-w-0 flex-1"
          size="sm"
        >
          <SelectValue>
            {picked ? targetLabel(picked) : rule ? 'Missing field' : 'Always'}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {!listed && <SelectItem value={ALWAYS_OPTION}>Always</SelectItem>}
          {rule && !byId.has(rule.ref) && (
            <SelectItem value={`#${rule.ref}`}>Missing field</SelectItem>
          )}
          {choices.map((entry) => (
            <SelectItem key={entry.fieldId} value={`#${entry.fieldId}`}>
              {targetLabel(entry)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  };

  return (
    <div className="grid grid-cols-[5rem_1fr] items-center gap-2 text-sm">
      <Label htmlFor={`${fieldId}-label`}>Label</Label>
      <Input
        id={`${fieldId}-label`}
        className="h-8"
        value={element.label}
        onChange={(event) => update({ label: event.target.value })}
      />
      <FieldNameInput element={element} writeName={writeName} />
      <Label htmlFor={`${fieldId}-kind`}>Kind</Label>
      <Select
        value={kind}
        onValueChange={(nextValue) => {
          if (nextValue != null && isKind(nextValue)) {
            update({ kind: nextValue });
          }
        }}
      >
        <SelectTrigger id={`${fieldId}-kind`} size="sm">
          <SelectValue>{KINDS[kind]}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {Object.entries(KINDS).map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Label htmlFor={`${fieldId}-role`}>Role</Label>
      <Input
        id={`${fieldId}-role`}
        className="h-8"
        list={`${fieldId}-roles`}
        value={element.role}
        onChange={(event) => update({ role: event.target.value })}
      />
      <datalist id={`${fieldId}-roles`}>
        {[...new Set(targets.map((entry) => entry.node.role))].map((role) => (
          <option key={role}>{role}</option>
        ))}
      </datalist>
      <Label htmlFor={`${fieldId}-required`}>Required</Label>
      <Checkbox
        id={`${fieldId}-required`}
        checked={element.required === true}
        onCheckedChange={(checked) =>
          update({ required: checked === true || undefined })
        }
      />
      {(kind === 'choice' || kind === 'multiple') && (
        <>
          <Label className="self-start pt-2">Options</Label>
          <div className="flex flex-col gap-1">
            {options.map((option, index) => (
              <div key={option.value} className="flex gap-1">
                <Input
                  aria-label={`Option ${index + 1}`}
                  className="h-8"
                  value={option.label}
                  onChange={(event) =>
                    update({
                      options: options.map((entry) =>
                        entry === option
                          ? { ...entry, label: event.target.value }
                          : entry
                      ),
                    })
                  }
                />
                <Button
                  aria-label={`Remove option ${index + 1}`}
                  size="icon-sm"
                  variant="ghost"
                  onClick={() =>
                    update({
                      options: options.filter((entry) => entry !== option),
                    })
                  }
                >
                  <XIcon />
                </Button>
              </div>
            ))}
            <Button
              className="w-fit"
              size="sm"
              variant="ghost"
              onClick={() =>
                update({
                  options: [
                    ...options,
                    {
                      label: `Option ${options.length + 1}`,
                      value: crypto.randomUUID().slice(0, 8),
                    },
                  ],
                })
              }
            >
              <PlusIcon />
              Add option
            </Button>
          </div>
        </>
      )}
      {kind === 'multiple' && (
        <FieldCountsInput element={element} writeCounts={writeCounts} />
      )}
      <Label
        className="self-start pt-1.5"
        htmlFor={listed ? undefined : `${fieldId}-condition`}
      >
        Show when
      </Label>
      {listed && (
        <Select
          value={match}
          onValueChange={(form) => {
            if (form === 'all' || form === 'any') writeRules(rules, form);
          }}
        >
          <SelectTrigger aria-label="Match" size="sm">
            <SelectValue>
              {match === 'all' ? 'Match all' : 'Match any'}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Match all</SelectItem>
            <SelectItem value="any">Match any</SelectItem>
          </SelectContent>
        </Select>
      )}
      {rows.map((rule, index) => {
        const target = rule ? byId.get(rule.ref)?.node : undefined;
        const tests = target ? fillableTests(target) : [];
        const problem = !rule
          ? undefined
          : !target
            ? 'missing-target'
            : !FIELD_TESTS[target.kind].includes(rule.test)
              ? 'unsupported-test'
              : (
                    needsValue(rule.test)
                      ? !fitsRuleValue(target, rule.test, rule.value)
                      : rule.value !== undefined
                  )
                ? 'invalid-value'
                : undefined;
        const setRule = (next: FieldConditionTest) =>
          writeRules(
            rules.map((kept, at) =>
              at === index ? keepExtra(kept, next) : kept
            )
          );

        return (
          <div
            // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Rules may repeat, and an edited rule keeps its row so its input keeps focus.
            key={index}
            className="col-start-2 flex min-w-0 flex-col gap-1"
          >
            <div className="flex gap-1">
              {targetSelect(index, rule)}
              {listed && (
                <Button
                  aria-label={`Remove rule ${index + 1}`}
                  size="icon-sm"
                  variant="ghost"
                  onClick={() =>
                    writeRules(rules.filter((_, at) => at !== index))
                  }
                >
                  <XIcon />
                </Button>
              )}
            </div>
            {rule && target && (
              <div className="flex items-center gap-1">
                <Select
                  value={rule.test}
                  onValueChange={(nextTest) => {
                    if (nextTest == null || !isTest(nextTest)) return;

                    setRule(
                      conditionOn(
                        rule.ref,
                        target,
                        nextTest,
                        fitsRuleValue(target, nextTest, rule.value)
                          ? rule.value
                          : undefined
                      )
                    );
                  }}
                >
                  <SelectTrigger
                    aria-label={listed ? `Rule ${index + 1} test` : 'Test'}
                    size="sm"
                  >
                    <SelectValue>{TEST_LABELS[rule.test]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {[...new Set([...tests, rule.test])].map((test) => (
                      <SelectItem key={test} value={test}>
                        {TEST_LABELS[test]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {needsValue(rule.test) && tests.includes(rule.test) && (
                  <FieldValueInput
                    key={rule.ref}
                    clearable={false}
                    kind={target.kind}
                    label={
                      listed ? `Rule ${index + 1} value` : 'Compared value'
                    }
                    options={target.options}
                    value={rule.value}
                    onChange={(value) =>
                      setRule(conditionOn(rule.ref, target, rule.test, value))
                    }
                  />
                )}
              </div>
            )}
            {problem && (
              <p className="text-xs text-destructive">
                {RULE_PROBLEMS[problem]}
              </p>
            )}
          </div>
        );
      })}
      {rules.length > 0 && canAddRule && (
        <Button
          className="col-start-2 w-fit"
          size="sm"
          variant="ghost"
          onClick={() => {
            const nextRule = nextAddedRule();

            if (nextRule) writeRules([...rules, nextRule]);
          }}
        >
          <PlusIcon />
          Add rule
        </Button>
      )}
    </div>
  );
}

function FieldNameInput({
  element,
  writeName,
}: {
  element: FieldNode;
  writeName: React.Ref<() => 'refused' | 'written'>;
}) {
  const editor = useEditor();
  const { fieldId, name } = element;
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [nameDraft, setNameDraft] = React.useState<{
    refused: 'invalid' | 'write' | false;
    stored?: string;
    text: string;
  } | null>(null);

  if (nameDraft && nameDraft.stored !== name) setNameDraft(null);

  const write = (focusOnRefusal = false) => {
    if (!nameDraft) return 'written';

    const next = nameDraft.text === '' ? undefined : nameDraft.text;

    if (next === name) {
      setNameDraft(null);

      return 'written';
    }

    const result = editor.updateResult((tx) => {
      fieldUpdate(tx, fieldId, { name: next });

      return true;
    });

    if (result.status === 'refused') {
      setNameDraft({
        ...nameDraft,
        refused:
          result.code === 'schema' ||
          result.code === 'invalid-content' ||
          result.code === 'invalid-field-name'
            ? 'invalid'
            : 'write',
      });
      if (focusOnRefusal) inputRef.current?.focus();

      return 'refused';
    }

    if (
      result.status !== 'committed' &&
      !(
        result.status === 'unchanged' &&
        fieldRead(editor, fieldId)?.node.name === next
      )
    ) {
      setNameDraft({ ...nameDraft, refused: 'write' });
      if (focusOnRefusal) inputRef.current?.focus();

      return 'refused';
    }

    setNameDraft(null);

    return 'written';
  };

  React.useImperativeHandle(writeName, () => () => write(true));

  return (
    <>
      <Label htmlFor={`${fieldId}-name`}>Name</Label>
      <Input
        ref={inputRef}
        id={`${fieldId}-name`}
        className="h-8"
        aria-describedby={
          nameDraft?.refused ? `${fieldId}-name-error` : undefined
        }
        aria-invalid={Boolean(nameDraft?.refused) || undefined}
        value={nameDraft?.text ?? name ?? ''}
        onBlur={() => write(false)}
        onChange={(event) =>
          setNameDraft({
            refused: false,
            stored: name,
            text: event.target.value,
          })
        }
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
            write(true);
          }
        }}
      />
      {nameDraft?.refused && (
        <p
          id={`${fieldId}-name-error`}
          className="col-start-2 text-xs text-destructive"
          role="alert"
        >
          {nameDraft.refused === 'write'
            ? 'Not saved.'
            : 'A name cannot start or end with a space or hold a tab, a line break or another control character.'}
        </p>
      )}
    </>
  );
}

type CountDraft = Readonly<{ badInput: boolean; text: string }>;

const parseCount = (
  fieldDraft: CountDraft | null,
  stored: number | undefined
): { invalid: boolean; value?: number } => {
  if (!fieldDraft || fieldDraft.badInput) {
    return { invalid: false, value: stored };
  }
  if (fieldDraft.text.trim() === '') {
    return { invalid: false, value: undefined };
  }

  const parsed = Number(fieldDraft.text);

  return Number.isInteger(parsed)
    ? { invalid: false, value: parsed }
    : { invalid: true };
};

const evaluateCounts = (
  minDraft: CountDraft | null,
  maxDraft: CountDraft | null,
  storedMin: number | undefined,
  storedMax: number | undefined,
  target?: 'max' | 'min'
) => {
  const minParsed = parseCount(minDraft, storedMin);
  const maxParsed = parseCount(maxDraft, storedMax);
  const minOwnBad =
    minParsed.invalid || (minParsed.value !== undefined && minParsed.value < 2);
  const maxOwnBad =
    maxParsed.invalid || (maxParsed.value !== undefined && maxParsed.value < 1);
  const minAgainst = maxOwnBad ? storedMax : maxParsed.value;
  const maxAgainst = minOwnBad ? storedMin : minParsed.value;
  const minCrossed =
    !minOwnBad &&
    minParsed.value !== undefined &&
    minAgainst !== undefined &&
    minParsed.value > minAgainst;
  const maxCrossed =
    !maxOwnBad &&
    maxParsed.value !== undefined &&
    maxAgainst !== undefined &&
    maxParsed.value < maxAgainst;
  const bothValidIndividually = !minOwnBad && !maxOwnBad;
  const onlyMinEdited = minDraft !== null && maxDraft === null;
  const onlyMaxEdited = maxDraft !== null && minDraft === null;
  const blameMin = onlyMinEdited || (!onlyMaxEdited && target !== 'max');
  const minBad =
    minOwnBad || (bothValidIndividually ? minCrossed && blameMin : minCrossed);
  const maxBad =
    maxOwnBad || (bothValidIndividually ? minCrossed && !blameMin : maxCrossed);

  return {
    maxBad,
    maxCrossed,
    maxOwnBad,
    maxValue: maxParsed.value,
    minBad,
    minCrossed,
    minOwnBad,
    minValue: minParsed.value,
  };
};

type CountError = 'invalid' | 'write' | false;

function FieldCountsInput({
  element,
  writeCounts,
}: {
  element: FieldNode;
  writeCounts: React.Ref<(focusOnRefusal: boolean) => 'refused' | 'written'>;
}) {
  const editor = useEditor();
  const { fieldId, max, min } = element;
  const minInputRef = React.useRef<HTMLInputElement>(null);
  const maxInputRef = React.useRef<HTMLInputElement>(null);
  const focusAfterResetRef = React.useRef<'max' | 'min' | null>(null);
  const [drafts, setDrafts] = React.useState<{
    max: CountDraft | null;
    min: CountDraft | null;
    storedMax?: number;
    storedMin?: number;
  }>({ max: null, min: null, storedMax: max, storedMin: min });
  const [errors, setErrors] = React.useState<{
    max: CountError;
    min: CountError;
  }>({
    max: false,
    min: false,
  });
  const [resets, setResets] = React.useState<{ max: number; min: number }>({
    max: 0,
    min: 0,
  });

  React.useLayoutEffect(() => {
    const target = focusAfterResetRef.current;

    if (!target) return;

    focusAfterResetRef.current = null;
    (target === 'min' ? minInputRef : maxInputRef).current?.focus();
  }, [resets]);

  if (!Object.is(drafts.storedMin, min) || !Object.is(drafts.storedMax, max)) {
    const minChanged = !Object.is(drafts.storedMin, min);
    const maxChanged = !Object.is(drafts.storedMax, max);
    const nextMinDraft = minChanged ? null : drafts.min;
    const nextMaxDraft = maxChanged ? null : drafts.max;

    setDrafts({
      max: nextMaxDraft,
      min: nextMinDraft,
      storedMax: max,
      storedMin: min,
    });
    if (errors.min || errors.max) {
      const check = evaluateCounts(nextMinDraft, nextMaxDraft, min, max);

      setErrors({
        max: maxChanged
          ? false
          : errors.max === 'invalid' && (check.maxOwnBad || check.maxCrossed)
            ? 'invalid'
            : false,
        min: minChanged
          ? false
          : errors.min === 'invalid' && (check.minOwnBad || check.minCrossed)
            ? 'invalid'
            : false,
      });
    }
  }

  const commit = (
    reason: 'blur' | 'close' | 'enter',
    target?: 'max' | 'min',
    focusOnRefusal = false
  ): 'refused' | 'written' => {
    const clearMinBad =
      drafts.min?.badInput === true && (reason !== 'blur' || target === 'min');
    const clearMaxBad =
      drafts.max?.badInput === true && (reason !== 'blur' || target === 'max');

    if (clearMinBad || clearMaxBad) {
      if (reason === 'enter' && target) {
        focusAfterResetRef.current = target;
      }
      setResets((current) => ({
        max: current.max + (clearMaxBad ? 1 : 0),
        min: current.min + (clearMinBad ? 1 : 0),
      }));
    }

    const nextMinDraft = clearMinBad ? null : drafts.min;
    const nextMaxDraft = clearMaxBad ? null : drafts.max;

    if (!nextMinDraft && !nextMaxDraft) {
      if (clearMinBad || clearMaxBad) {
        setDrafts({ max: null, min: null, storedMax: max, storedMin: min });
      }
      if (errors.min || errors.max) setErrors({ max: false, min: false });

      return 'written';
    }

    const check = evaluateCounts(nextMinDraft, nextMaxDraft, min, max, target);

    if (check.minBad || check.maxBad) {
      if (clearMinBad || clearMaxBad) {
        setDrafts({
          max: nextMaxDraft,
          min: nextMinDraft,
          storedMax: max,
          storedMin: min,
        });
      }
      setErrors({
        max: check.maxBad ? 'invalid' : false,
        min: check.minBad ? 'invalid' : false,
      });
      if (focusOnRefusal) {
        (check.minBad ? minInputRef : maxInputRef).current?.focus();
      }

      return 'refused';
    }

    const patch: { max?: number; min?: number } = {};

    if (!Object.is(check.minValue, min)) patch.min = check.minValue;
    if (!Object.is(check.maxValue, max)) patch.max = check.maxValue;

    if ('min' in patch || 'max' in patch) {
      const committed = editor.update((tx) => {
        fieldUpdate(tx, fieldId, patch);

        return true;
      });

      if (!committed) {
        const minFailed = 'min' in patch;
        const maxFailed = 'max' in patch;

        setErrors({
          max: maxFailed ? 'write' : false,
          min: minFailed ? 'write' : false,
        });
        if (focusOnRefusal) {
          (minFailed ? minInputRef : maxInputRef).current?.focus();
        }

        return 'refused';
      }
    }

    setDrafts({
      max: null,
      min: null,
      storedMax: check.maxValue,
      storedMin: check.minValue,
    });
    setErrors({ max: false, min: false });

    return 'written';
  };

  React.useImperativeHandle(
    writeCounts,
    () => (focusOnRefusal) => commit('close', undefined, focusOnRefusal)
  );

  const renderInput = (setting: 'max' | 'min') => {
    const id = `${fieldId}-${setting}`;
    const draft = drafts[setting];
    const stored = setting === 'min' ? min : max;
    const refused = errors[setting];

    return (
      <React.Fragment key={setting}>
        <Label htmlFor={id}>{setting === 'min' ? 'Min' : 'Max'}</Label>
        <Input
          key={resets[setting]}
          ref={setting === 'min' ? minInputRef : maxInputRef}
          id={id}
          className="h-8"
          aria-describedby={refused ? `${id}-error` : undefined}
          aria-invalid={Boolean(refused) || undefined}
          min={setting === 'min' ? 2 : 1}
          step={1}
          type="number"
          value={draft?.text ?? (stored === undefined ? '' : String(stored))}
          onBlur={() => commit('blur', setting, false)}
          onInput={(event) => {
            const input = event.currentTarget;
            const nextDraft: CountDraft = {
              badInput: input.validity.badInput,
              text: input.value,
            };
            const nextMinDraft = setting === 'min' ? nextDraft : drafts.min;
            const nextMaxDraft = setting === 'max' ? nextDraft : drafts.max;

            setDrafts((current) => ({
              ...current,
              [setting]: nextDraft,
            }));
            setErrors((current) => {
              if (!current.min && !current.max) return current;

              const other = setting === 'min' ? 'max' : 'min';
              const check = evaluateCounts(
                nextMinDraft,
                nextMaxDraft,
                min,
                max
              );
              const keepOther: CountError =
                current[other] === 'invalid' &&
                (other === 'min'
                  ? check.minOwnBad || check.minCrossed
                  : check.maxOwnBad || check.maxCrossed)
                  ? 'invalid'
                  : current[other] === 'write'
                    ? 'write'
                    : false;

              return {
                max: setting === 'max' ? false : keepOther,
                min: setting === 'min' ? false : keepOther,
              };
            });
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
              commit('enter', setting, true);
            }
          }}
        />
        {refused && (
          <p
            id={`${id}-error`}
            className="col-start-2 text-xs text-destructive"
            role="alert"
          >
            {refused === 'write'
              ? 'Not saved.'
              : setting === 'min'
                ? 'Min takes a whole number of at least 2 and no more than Max, or tick Required for at least 1.'
                : 'Max takes a whole number of at least 1 and no less than Min.'}
          </p>
        )}
      </React.Fragment>
    );
  };

  return (
    <>
      {renderInput('min')}
      {renderInput('max')}
    </>
  );
}

const NO_OPTION = '__none__';
const optionToken = (option: FieldOption) => `option:${option.value}`;

const entryOf = (
  kind: FieldKind,
  input: HTMLInputElement,
  clearable: boolean
): { value?: ScalarFieldValue } | null => {
  // The browser reports a number or date typed in part as bad input.
  if (input.validity.badInput) return null;
  if (input.value === '') {
    if (clearable) return { value: undefined };

    return kind === 'text' ? { value: '' } : null;
  }

  const value = kind === 'number' ? input.valueAsNumber : input.value;

  return fitsField({ kind }, value) ? { value } : null;
};

function FieldValueInput({
  clearable = true,
  kind,
  label,
  onChange,
  onKeyDown,
  options,
  value,
}: {
  clearable?: boolean;
  kind: FieldKind;
  label: string;
  onChange: (value: ScalarFieldValue | undefined) => void;
  onKeyDown?: React.KeyboardEventHandler;
  options?: readonly FieldOption[];
  value?: ScalarFieldValue;
}) {
  const [draft, setDraft] = React.useState<{
    kind: FieldKind;
    stored?: ScalarFieldValue;
    text: string;
  } | null>(null);
  const [resets, setResets] = React.useState(0);

  if (draft && (draft.kind !== kind || !Object.is(draft.stored, value))) {
    setDraft(null);
  }

  if (kind === 'checkbox') {
    return (
      <Checkbox
        aria-label={label}
        checked={value === true}
        onCheckedChange={(checked) => onChange(checked === true)}
      />
    );
  }
  if (kind === 'choice' || kind === 'multiple') {
    const picked = options?.find((option) => option.value === value);

    return (
      <Select
        value={picked ? optionToken(picked) : NO_OPTION}
        onValueChange={(nextValue) => {
          const option = options?.find(
            (entry) => optionToken(entry) === nextValue
          );

          if (option) onChange(option.value);
          else if (nextValue === NO_OPTION && clearable) {
            onChange(undefined);
          }
        }}
      >
        <SelectTrigger
          aria-label={label}
          size="sm"
          onKeyDown={(event) => {
            if (
              event.key === 'Tab' &&
              event.currentTarget.getAttribute('aria-expanded') !== 'true'
            ) {
              onKeyDown?.(event);
            }
          }}
        >
          <SelectValue>
            {picked
              ? optionLabel(picked, options?.indexOf(picked) ?? 0)
              : 'None'}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {(clearable || !picked) && (
            <SelectItem value={NO_OPTION}>None</SelectItem>
          )}
          {options?.map((option, index) => (
            <SelectItem key={option.value} value={optionToken(option)}>
              {optionLabel(option, index)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  return (
    <Input
      key={resets}
      aria-label={label}
      className={cn(
        'h-8',
        (kind === 'signature' || kind === 'initials') && 'font-serif italic'
      )}
      placeholder={
        kind === 'signature'
          ? 'Type your signature'
          : kind === 'initials'
            ? 'Type your initials'
            : undefined
      }
      type={kind === 'number' || kind === 'date' ? kind : 'text'}
      value={draft?.text ?? (value === undefined ? '' : String(value))}
      onBlur={(event) => {
        // A partial number or date reads as an empty value, so React never
        // clears it from an input whose stored answer is empty, and WebKit
        // keeps a partial date through an empty value write.
        if (event.currentTarget.validity.badInput) {
          setResets((count) => count + 1);
        }
        setDraft(null);
      }}
      onInput={(event) => {
        const entry = entryOf(kind, event.currentTarget, clearable);

        if (entry) onChange(entry.value);
        setDraft({
          kind,
          stored: entry ? entry.value : value,
          text: event.currentTarget.value,
        });
      }}
      onKeyDown={onKeyDown}
    />
  );
}

export const FieldKit = [
  FieldPlugin,
  nodeView({
    component: FieldElement,
    type: FieldPlugin.key,
  }),
];
