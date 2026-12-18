'use client';

import { cn } from 'cn';
import { ArrowDownIcon, CheckIcon } from 'lucide-react';
import { BaseLintPlugin, type LintRule } from 'platejs/lint';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useLocale } from '@/hooks/useLocale';
import { getI18nValues } from '@/i18n/getI18nValues';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import {
  commaSpacing,
  fillerWords,
  fixAllLintFindings,
  isProse,
  LintKit,
  SentenceLensAssist,
  useLintFindings,
  useLintFindingsAt,
} from '@/registry/components/editor/lint';
import { EditorKit } from '@/registry/components/editor/plugins';
import { ComplianceGuardrailsPanel } from '@/registry/examples/guardrails-demo';

type GuardrailsTab = 'guardrails' | 'lint';

const TABS: ReadonlyArray<{ id: GuardrailsTab; label: string }> = [
  { id: 'guardrails', label: 'Compliance Guardrails' },
  { id: 'lint', label: 'Writing & Style Lint' },
];

const TERMS = [
  { fix: 'email', pattern: /\be-mail\b/gi },
  { fix: 'website', pattern: /\bweb site\b/gi },
];

const SEVERITY_DOT: Record<'error' | 'info' | 'warning', string> = {
  error: 'bg-destructive',
  info: 'bg-sky-600 dark:bg-sky-400',
  warning: 'bg-amber-600 dark:bg-amber-400',
};

// Answers like a style-guide service would: asynchronously, and cancelled
// whenever the block changes again.
const reviewTerminology = (text: string, signal: AbortSignal) =>
  new Promise<Array<{ end: number; fix: string; start: number }>>(
    (resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }

      const timer = setTimeout(() => {
        resolve(
          TERMS.flatMap(({ fix, pattern }) =>
            Array.from(text.matchAll(pattern), (match) => ({
              end: match.index + match[0].length,
              fix,
              start: match.index,
            }))
          )
        );
      }, 300);

      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    }
  );

const terminology: LintRule = {
  check: async (text, { block, editor, signal }) => {
    if (!isProse(editor, block)) return [];

    const terms = await reviewTerminology(text, signal);

    return terms.map(({ end, fix, start }) => ({
      end,
      fixes: [fix],
      message: `Use "${fix}" per the style guide.`,
      start,
    }));
  },
  id: 'server/terminology',
  severity: 'info',
};

function LintBar() {
  const editor = useEditor();
  const lint = editor.plugin(BaseLintPlugin);
  const findings = useLintFindings();
  const activeFindings = useLintFindingsAt();
  const activeIds = new Set(activeFindings.map((finding) => finding.id));
  const [open, setOpen] = React.useState(false);
  const severities = (['error', 'warning', 'info'] as const).filter(
    (severity) => findings.some((finding) => finding.severity === severity)
  );
  const fixableCount = findings.filter(
    (finding) => finding.fixes.length > 0
  ).length;

  return (
    <div
      className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3"
      data-slot="lint-bar"
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            className="h-7 gap-2 px-2 font-normal"
            disabled={findings.length === 0}
            size="sm"
            variant="ghost"
          >
            {findings.length === 0 ? (
              <CheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <span aria-hidden="true" className="flex -space-x-0.5">
                {severities.map((severity) => (
                  <span
                    key={severity}
                    className={cn(
                      'size-2 rounded-full ring-2 ring-background',
                      SEVERITY_DOT[severity]
                    )}
                  />
                ))}
              </span>
            )}
            <span aria-live="polite" role="status">
              {findings.length === 0
                ? 'All clear'
                : findings.length === 1
                  ? '1 issue'
                  : `${findings.length} issues`}
            </span>
          </Button>
        </PopoverTrigger>
        {open ? (
          <PopoverContent
            align="start"
            className="max-h-80 w-80 overflow-y-auto p-1"
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <ol aria-label="Issues" className="flex flex-col">
              {findings.map((finding) => (
                <li key={finding.id}>
                  <button
                    aria-current={
                      activeIds.has(finding.id) ? 'true' : undefined
                    }
                    className="flex w-full items-start gap-2.5 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent aria-[current=true]:bg-accent"
                    data-severity={finding.severity}
                    type="button"
                    onClick={() => {
                      const range = lint.api.range(finding.id);

                      setOpen(false);
                      lint.update.select(finding.id);
                      if (range) {
                        editor.api.dom.scrollIntoView(range, {
                          scrollMode: 'if-needed',
                        });
                      }
                      editor.api.dom.focus();
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'mt-1.5 size-2 shrink-0 rounded-full',
                        SEVERITY_DOT[finding.severity]
                      )}
                    />
                    <span className="min-w-0">
                      <span className="font-medium">{finding.text.trim()}</span>{' '}
                      <span className="text-muted-foreground">
                        {finding.message}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </PopoverContent>
        ) : null}
      </Popover>
      <div className="flex items-center gap-1">
        <SentenceLensAssist />
        {fixableCount > 1 && (
          <Button
            className="h-7 px-2 text-muted-foreground"
            size="sm"
            variant="ghost"
            onClick={() => {
              setOpen(false);
              fixAllLintFindings(editor);
              editor.api.dom.focus();
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            Fix all
          </Button>
        )}
        <Button
          aria-label="Next issue"
          className="h-7 gap-1.5 px-2 text-muted-foreground"
          disabled={findings.length === 0}
          size="sm"
          variant="ghost"
          onClick={() => {
            lint.update.move(1);
            editor.api.dom.focus();
          }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <ArrowDownIcon className="size-3.5" />
          <span className="hidden sm:inline">Next issue</span>
          <kbd className="hidden rounded border bg-muted px-1 font-sans text-[11px] leading-4 sm:inline">
            F8
          </kbd>
        </Button>
      </div>
    </div>
  );
}

function WritingLintPanel({ switcher }: { switcher: React.ReactNode }) {
  const locale = useLocale();
  const editor = useCreateEditor(
    {
      initialValue: getI18nValues(locale).lint,
      plugins: [
        ...EditorKit.filter(
          (plugin) => plugin.name !== FixedToolbarPlugin.name
        ),
        ...LintKit,
      ],
    },
    []
  );

  React.useEffect(() => {
    editor
      .plugin(BaseLintPlugin)
      .api.run([fillerWords, commaSpacing, terminology]);
  }, [editor]);

  return (
    <EditorRoot editor={editor}>
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">{switcher}</div>
        <div className="mx-auto flex h-[540px] max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl border bg-background shadow-xs">
          <LintBar />
          <EditorFrame className="min-h-0 flex-1">
            <EditorContainer aria-label="Linted document" role="region">
              <Editor aria-label="Linted editor" />
            </EditorContainer>
          </EditorFrame>
        </div>
      </div>
    </EditorRoot>
  );
}

export default function GuardrailsHost({
  defaultTab = 'guardrails',
}: {
  defaultTab?: GuardrailsTab;
} = {}) {
  const [activeTab, setActiveTab] = React.useState<GuardrailsTab>(defaultTab);

  const switcher = (
    <div
      aria-label="Compliance and lint views"
      className="flex flex-wrap items-center gap-0.5 rounded-full border bg-muted/40 p-0.5"
      role="tablist"
    >
      {TABS.map((tab) => (
        <Button
          key={tab.id}
          aria-selected={activeTab === tab.id}
          className="h-6 rounded-full px-2.5 text-xs"
          role="tab"
          size="xs"
          type="button"
          variant={activeTab === tab.id ? 'secondary' : 'ghost'}
          onClick={() => setActiveTab(tab.id)}
        >
          {tab.label}
        </Button>
      ))}
    </div>
  );

  return (
    <div className="w-full" data-slot="guardrails-demo">
      {activeTab === 'guardrails' ? (
        <ComplianceGuardrailsPanel switcher={switcher} />
      ) : (
        <WritingLintPanel switcher={switcher} />
      )}
    </div>
  );
}
