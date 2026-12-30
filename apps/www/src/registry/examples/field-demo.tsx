'use client';

import { cn } from 'cn';
import { ArrowRightIcon, CheckIcon } from 'lucide-react';
import { createEditor, getPluginStore, valueOf } from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import {
  FieldPlugin as CoreFieldPlugin,
  readFields,
  fieldGetSubmission,
  fieldList,
  fieldUpdate,
} from 'platejs/field';
import { FieldPlugin } from 'platejs/field/react';
import { HtmlPlugin } from 'platejs/html';
import {
  EditorRoot,
  nodeView,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  usePluginStore,
} from 'platejs/react';
import { type EditorElementProps, EditorStatic } from 'platejs/static';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-spec';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-spec';
import { DateKit } from '@/registry/components/editor/date';
import { BaseDateKit } from '@/registry/components/editor/date-shell';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  closeFieldSettings,
  FieldElement,
  type FieldElementProps,
  focusField,
  focusNextRequiredField,
} from '@/registry/components/editor/field';
import { FieldElementStatic } from '@/registry/components/editor/field-shell';
import { FieldToolbarButton } from '@/registry/components/editor/field-toolbar-button';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { MentionKit } from '@/registry/components/editor/mention';
import { BaseMentionKit } from '@/registry/components/editor/mention-shell';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { TableKit } from '@/registry/components/editor/table';
import { BaseTableKit } from '@/registry/components/editor/table-shell';
import { Toolbar } from '@/registry/components/editor/toolbar';

import {
  AuthorSchemaPanel,
  ExportPanel,
  type FieldDemoTab,
  type FieldSubmitted,
  pill,
  segment,
  segmented,
  SegmentedToggle,
  SubmissionPanel,
} from './field-demo-tabs';
import { submitLease as submitLeaseCn } from './values/cn/field-submit-value';
import {
  formatFieldDisplayValue,
  invalidFieldIds,
  replaySubmission,
  requiredProgress,
  roleName,
  sampleAnswers,
  seededSubmissions,
  submitLease,
  type SubmitLease,
} from './values/field-submit-value';

type VisibleTab = 'authoring' | 'fill' | 'serialization';

const TABS: readonly VisibleTab[] = ['fill', 'authoring', 'serialization'];
const MIRROR_CSS =
  '[data-slot="field-demo"] [data-field-id][data-state="open"]{border-color:var(--foreground)!important;background-color:color-mix(in oklab,var(--primary) 8%,transparent)!important;box-shadow:0 0 0 2px color-mix(in oklab,var(--ring) 35%,transparent);}[data-slot="field-demo"]:has([data-field-id="tenant"][data-state="open"]) [data-field-id="tenant-again"],[data-slot="field-demo"]:has([data-field-id="tenant-again"][data-state="open"]) [data-field-id="tenant"]{border-style:dashed!important;border-color:var(--ring)!important;background-color:color-mix(in oklab,var(--primary) 3%,transparent)!important;}';

const PrintContext = React.createContext<{
  lease: Pick<SubmitLease, 'currency' | 'locale'>;
  skipped: ReadonlySet<string>;
}>({ lease: { currency: 'USD', locale: 'en-US' }, skipped: new Set() });

function LeaseFieldEn(props: FieldElementProps) {
  return (
    <FieldElement
      {...props}
      formatValue={(el) => formatFieldDisplayValue(el, submitLease)}
    />
  );
}

function LeaseFieldCn(props: FieldElementProps) {
  return (
    <FieldElement
      {...props}
      formatValue={(el) => formatFieldDisplayValue(el, submitLeaseCn)}
    />
  );
}

const TypedFieldPlugin = FieldPlugin as typeof FieldPlugin & {
  readonly __store?: { fillRole?: string | null };
};

function PrintField(props: EditorElementProps<FieldElementProps['element']>) {
  const { lease, skipped } = React.useContext(PrintContext);
  const isSkipped =
    typeof props.element.fieldId === 'string' &&
    skipped.has(props.element.fieldId);
  const field = (
    <FieldElementStatic
      {...props}
      renderFieldStatic={(el) =>
        isSkipped ? (
          <span className="text-muted-foreground italic">N/A</span>
        ) : (el.kind === 'number' || el.kind === 'date') &&
          el.value !== undefined ? (
          formatFieldDisplayValue(el as FieldElementProps['element'], lease)
        ) : undefined
      }
    />
  );
  return !isSkipped &&
    props.element.kind === 'checkbox' &&
    props.element.name === 'has_pet' ? (
    <span className="inline-flex items-baseline gap-1">
      {field}
      <span>
        {typeof props.element.label === 'string' ? props.element.label : null}
      </span>
    </span>
  ) : (
    field
  );
}

const presentation = createEditor({
  plugins: [
    ...BaseBasicBlocksKit,
    ...BaseBasicMarksKit,
    ...BaseTableKit,
    ...BaseDateKit,
    ...BaseMentionKit,
    CoreFieldPlugin.configure({ component: PrintField }),
  ],
});

function FieldWorkspace({
  defaultTab,
  lease,
}: {
  defaultTab: FieldDemoTab;
  lease: SubmitLease;
}) {
  const { copy } = lease;
  const editor = useEditor();
  const modelEditor = useEditor();
  const fillRole = usePluginStore(TypedFieldPlugin, 'fillRole') ?? null;
  const fields = useEditorSelector((c) => fieldList(c), {
    dependsOn: 'document',
    equalityFn: Object.is,
  });
  const [tab, setTab] = React.useState<VisibleTab>(() =>
    defaultTab === 'submit' ? 'fill' : defaultTab
  );
  const [role, setRole] = React.useState(lease.tenant);
  const [accepted, setAccepted] = React.useState(() =>
    seededSubmissions(lease, valueOf(editor))
  );
  const [shown, setShown] = React.useState<FieldSubmitted | null>(null);
  const [view, setView] = React.useState('summary');

  const current =
    shown?.fields === fields && shown.role === fillRole ? shown : null;
  const { done, total } = requiredProgress(fields, fillRole);
  const ready = done === total;
  const submitted = current?.ok === true;
  const invalidIds =
    current && !current.ok ? invalidFieldIds(fields, current.issues) : [];
  const invalidCss =
    invalidIds.length > 0
      ? `${invalidIds.map((id) => `[data-slot="field-demo"] [data-field-id="${id}"]`).join(',')}{border-color:var(--destructive)!important;background-color:color-mix(in oklab,var(--destructive) 8%,transparent)!important;box-shadow:0 0 0 2px color-mix(in oklab,var(--destructive) 20%,transparent);}`
      : '';

  const printDoc =
    tab === 'fill' && view === 'print'
      ? current?.ok
        ? current.document
        : valueOf(editor)
      : null;
  const printContextValue = React.useMemo(
    () => ({
      lease,
      skipped: new Set(
        printDoc
          ? readFields(printDoc)
              .filter((f) => f.applies === false)
              .map((f) => f.fieldId)
          : []
      ),
    }),
    [lease, printDoc]
  );

  const runClosed = (fn: () => void) => {
    if (closeFieldSettings(modelEditor)) fn();
  };
  const setFillRole = (next: string | null) =>
    getPluginStore(editor, FieldPlugin).set({ fillRole: next });
  const openTab = (next: VisibleTab) =>
    runClosed(() => {
      setTab(next);
      setFillRole(next === 'authoring' ? null : role);
    });
  const switchRole = (next: string) =>
    runClosed(() => {
      setRole(next);
      setFillRole(next);
    });
  const submit = () =>
    fillRole !== null &&
    runClosed(() => {
      const next = replaySubmission(
        accepted,
        valueOf(editor),
        fillRole,
        (other) => fieldGetSubmission(editor, other),
        lease
      );
      if (next.ok) setAccepted(next.accepted);
      setShown({ ...next, fields, role: fillRole });
      setTab('fill');
    });
  const prefill = () =>
    runClosed(() => {
      editor.update((tx) => {
        for (const [fieldId, value] of sampleAnswers(fields, lease)) {
          fieldUpdate(tx, fieldId, { value });
        }
      });
      if (tab === 'fill') switchRole(lease.tenant);
    });
  const focus = (fieldId: string) =>
    focusField(modelEditor, fieldId, { open: true });

  return (
    <div className="@container w-full overflow-hidden rounded-xl border bg-background shadow-xs">
      <style>{`${MIRROR_CSS}${invalidCss}`}</style>
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2">
        <div aria-label="Field demo views" className={segmented} role="tablist">
          {TABS.map((id) => (
            <button
              key={id}
              aria-selected={tab === id}
              className={segment}
              data-state={tab === id ? 'on' : 'off'}
              role="tab"
              type="button"
              onClick={() => openTab(id)}
            >
              {copy.tabs[id]}
            </button>
          ))}
        </div>
        {tab === 'fill' && (
          <Button
            className="ms-auto h-7 px-2 text-xs sm:px-2.5"
            size="sm"
            variant="ghost"
            onClick={prefill}
          >
            <PlateAiIcon />
            <span className="hidden sm:inline">{copy.prefill}</span>
            <span className="sm:hidden">{copy.prefillShort}</span>
          </Button>
        )}
        {tab !== 'serialization' && (
          <div
            className={cn(
              'flex w-full items-center gap-2 sm:w-auto sm:flex-nowrap',
              tab === 'authoring' && 'sm:ms-auto'
            )}
          >
            {tab === 'authoring' ? (
              <Toolbar className="gap-0.5 p-0 [&_button]:h-7">
                <FieldToolbarButton label={copy.insertField} />
                <UndoToolbarButton />
                <RedoToolbarButton />
              </Toolbar>
            ) : (
              <>
                <SegmentedToggle
                  ariaLabel="Fill role"
                  options={[
                    [lease.tenant, roleName(lease, lease.tenant)],
                    [lease.landlord, roleName(lease, lease.landlord)],
                  ]}
                  value={fillRole ?? ''}
                  onChange={switchRole}
                />
                {total > 0 && (
                  <button
                    className={`${pill} justify-center px-2.5 enabled:cursor-pointer enabled:transition-colors enabled:hover:border-foreground/30 enabled:hover:text-foreground sm:w-32`}
                    data-state={submitted || ready ? 'done' : 'todo'}
                    disabled={submitted || ready}
                    title={
                      submitted || ready
                        ? undefined
                        : 'Jump to next required field'
                    }
                    type="button"
                    onClick={() => focusNextRequiredField(modelEditor)}
                  >
                    {(submitted || ready) && <CheckIcon />}
                    {submitted
                      ? copy.submitted
                      : ready
                        ? copy.ready
                        : copy.progress(done, total)}
                    {!submitted && !ready && <ArrowRightIcon />}
                  </button>
                )}
                <Button
                  className="ms-auto h-7 px-3 text-xs sm:ms-0"
                  disabled={submitted}
                  size="sm"
                  onClick={submit}
                >
                  {copy.submit}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      {printDoc ? (
        <div className="min-h-[545px] bg-background px-4 pt-5 pb-6 text-base sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] [&_.group\/table]:pe-7 [&_h2]:mt-0 [&_h2]:mb-3 [&_h2]:text-2xl sm:[&_h2]:text-3xl [&_th]:text-xs [&_th]:tracking-wide [&_th]:text-muted-foreground [&_th]:uppercase">
          <PrintContext.Provider value={printContextValue}>
            <EditorStatic
              className="text-base break-words whitespace-break-spaces"
              document={printDoc}
              editor={presentation}
            />
          </PrintContext.Provider>
        </div>
      ) : (
        <EditorFrame className="min-h-[545px] [&_[data-editor-value]]:text-base [&_[data-editor-value]]:font-normal [&_[data-slot=popover-trigger]:not([data-field-id])]:text-foreground [&_h2]:mt-0 [&_h2]:mb-3 [&_h2]:text-2xl sm:[&_h2]:text-3xl [&_th]:text-xs [&_th]:tracking-wide [&_th]:text-muted-foreground [&_th]:uppercase">
          <EditorContainer>
            <Editor aria-label="Lease" className="pt-5 pb-6" variant="demo" />
          </EditorContainer>
        </EditorFrame>
      )}
      {tab === 'fill' && (
        <SubmissionPanel
          current={current}
          lease={lease}
          role={fillRole ?? role}
          view={view}
          onContinue={switchRole}
          onFocus={focus}
          onView={setView}
        />
      )}
      {tab === 'authoring' && (
        <AuthorSchemaPanel fields={fields} lease={lease} onFocus={focus} />
      )}
      {tab === 'serialization' && <ExportPanel lease={lease} />}
    </div>
  );
}

export default function FieldDemo({
  defaultTab = 'fill',
}: {
  defaultTab?: FieldDemoTab;
}) {
  const isCn =
    typeof window !== 'undefined' && window.location.pathname.startsWith('/cn');
  const lease = isCn ? submitLeaseCn : submitLease;
  const editor = useCreateEditor({
    initialValue: lease.value,
    plugins: [
      HtmlPlugin,
      PointerPlugin,
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...TableKit,
      ...DateKit,
      ...MentionKit,
      FieldPlugin.configure({
        initialState: {
          fillRole: defaultTab === 'authoring' ? null : lease.tenant,
        },
      }),
      nodeView({
        component: isCn ? LeaseFieldCn : LeaseFieldEn,
        type: FieldPlugin.key,
      }),
      ...MarkdownKit,
    ],
  });

  return (
    <div className="mx-auto w-full max-w-4xl p-3 sm:p-4" data-slot="field-demo">
      <EditorRoot editor={editor}>
        <FieldWorkspace defaultTab={defaultTab} lease={lease} />
      </EditorRoot>
    </div>
  );
}
