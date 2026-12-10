'use client';

import { cn } from 'cn';
import { ArrowDownIcon, CheckIcon, PlusIcon } from 'lucide-react';
import type { Value } from 'platejs';
import {
  compileGuardrailRulepack,
  type GuardrailRulepack,
} from 'platejs/guardrails';
import { BaseLintPlugin, type LintRule } from 'platejs/lint';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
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
  createGuardrailsKit,
  FINTECH_GUARDRAIL_PACK,
  GUARDRAIL_PRESETS,
  GuardrailsPanel,
  GuardrailsPlugin,
} from '@/registry/components/editor/guardrails';
import {
  commaSpacing,
  fillerWords,
  fixAllLintFindings,
  isProse,
  LintKit,
  useLintFindings,
  useLintFindingsAt,
} from '@/registry/components/editor/lint';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { EditorKit } from '@/registry/components/editor/plugins';

const GUARDRAILS_INITIAL_VALUE: Value = [
  {
    children: [{ text: 'Q4 Client Portfolio Memo' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Equities rebounded in the fourth quarter, and the balanced portfolio closed the year up 7.8% after fees. We trimmed long-duration bonds in October and added short-term Treasuries as yields settled.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: 'Outlook' }],
    level: 3,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'We expect volatility to stay elevated into the first quarter. The plan keeps a 60/40 allocation, rebalances quarterly, and holds six months of cash for scheduled distributions.',
      },
    ],
    type: 'paragraph',
  },
];

const AI_DRAFT: Value = [
  {
    children: [
      {
        text: 'Next year, the income sleeve offers guaranteed returns with low fees. Reply by e-mail to opt in.',
      },
    ],
    type: 'paragraph',
  },
];

export function ComplianceGuardrailsPanel({
  switcher,
}: {
  switcher: React.ReactNode;
}) {
  const [presetIndex, setPresetIndex] = React.useState(0);
  const [customTerm, setCustomTerm] = React.useState('');
  const [extraTerms, setExtraTerms] = React.useState<readonly string[]>([]);
  const [ruleOpen, setRuleOpen] = React.useState(false);

  const compiledPack = React.useMemo(() => {
    const base: GuardrailRulepack =
      GUARDRAIL_PRESETS[presetIndex] ?? FINTECH_GUARDRAIL_PACK;

    return compileGuardrailRulepack(
      extraTerms.length === 0
        ? base
        : {
            ...base,
            rules: [
              ...base.rules,
              {
                category: 'claim',
                dismissable: false,
                enforcement: 'block-commit',
                id: 'custom/banned-terms',
                kind: 'banned-claim',
                message: 'Your team does not allow this phrase.',
                phrases: extraTerms,
                replacement: '',
                scope: 'prose',
                severity: 'error',
              },
            ],
          }
    );
  }, [extraTerms, presetIndex]);

  const guardrailsKit = React.useMemo(
    () => createGuardrailsKit(FINTECH_GUARDRAIL_PACK),
    []
  );

  const editor = useCreateEditor({
    initialValue: GUARDRAILS_INITIAL_VALUE,
    plugins: [...EditorKit, ...guardrailsKit],
  });

  React.useEffect(() => {
    editor.plugin(GuardrailsPlugin).api.setRulepack(compiledPack);
  }, [compiledPack, editor]);

  const insertAiDraft = () => {
    editor.update((tx) => {
      for (const node of AI_DRAFT) {
        tx.nodes.insert(node, { at: [tx.children().length] });
      }
    });
  };

  const addRule = (event: React.FormEvent) => {
    event.preventDefault();
    const term = customTerm.trim();
    if (!term) return;
    setExtraTerms((prev) => (prev.includes(term) ? prev : [...prev, term]));
    setCustomTerm('');
    setRuleOpen(false);
  };

  return (
    <EditorRoot editor={editor}>
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {switcher}
          <NativeSelect
            aria-label="Guardrail preset"
            size="sm"
            value={presetIndex}
            onChange={(event) => setPresetIndex(Number(event.target.value))}
          >
            {GUARDRAIL_PRESETS.map((preset, index) => (
              <NativeSelectOption key={preset.id} value={index}>
                {preset.name ?? preset.id}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <div className="ms-auto flex items-center gap-1.5">
            <Popover open={ruleOpen} onOpenChange={setRuleOpen}>
              <PopoverTrigger asChild>
                <Button size="sm" variant="ghost">
                  <PlusIcon />
                  Add rule
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-72">
                <form className="flex gap-1.5" onSubmit={addRule}>
                  <Input
                    aria-label="Phrase to block"
                    className="h-8"
                    placeholder="Phrase to block"
                    value={customTerm}
                    onChange={(event) => setCustomTerm(event.target.value)}
                  />
                  <Button size="sm" type="submit">
                    Add
                  </Button>
                </form>
              </PopoverContent>
            </Popover>
            <Button size="sm" variant="outline" onClick={insertAiDraft}>
              <PlateAiIcon />
              Insert AI draft
            </Button>
          </div>
        </div>

        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
          <EditorFrame className="min-h-[360px] rounded-md border">
            <EditorContainer>
              <Editor placeholder="Write your memo..." variant="demo" />
            </EditorContainer>
          </EditorFrame>
          <GuardrailsPanel pack={compiledPack} />
        </div>
      </div>
    </EditorRoot>
  );
}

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
          Next issue
          <kbd className="rounded border bg-muted px-1 font-sans text-[11px] leading-4">
            F8
          </kbd>
        </Button>
      </div>
    </div>
  );
}

export function WritingLintPanel({ switcher }: { switcher: React.ReactNode }) {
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
