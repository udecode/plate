'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  CheckIcon,
  DownloadIcon,
  PlusIcon,
  XIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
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
  type CompiledOpenTypeLensFont,
  compileOpenTypeLensFont,
  extractGuardrailLensPhrases,
  type OpenTypeLensPhraseRule,
} from '@/lib/opentype-lens-compiler';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import {
  GUARDRAIL_PRESETS,
  UNSLOP_GUARDRAIL_PACK,
} from '@/registry/components/editor/guardrails';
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

type GuardrailsTab = 'font' | 'guardrails' | 'lint';

const TABS: ReadonlyArray<{ id: GuardrailsTab; label: string }> = [
  { id: 'guardrails', label: 'Compliance Guardrails' },
  { id: 'lint', label: 'Writing & Style Lint' },
  { id: 'font', label: 'OpenType Font (.ttf)' },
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

const FONT_TEXTAREA_INITIAL = [
  '# Plate Lens Font: Zero JavaScript',
  '',
  '> Markdown, Anti-Slop, and Secrets Blackout compiled into one .ttf.',
  '',
  "We're thrilled to announce a **game-changing** `OpenType` compiler with ~~zero JS~~.",
  'Let that sink in. Compare: Let that sink into the sand.',
  'We leverage synergy in order to deliver guaranteed returns.',
  'API keys: sk_test_98a7f6d5c4b3a210 and ghp_SecretToken12345678 stay hidden.',
].join('\n');

let cachedBaseFontsPromise: Promise<{
  bold: Uint8Array;
  regular: Uint8Array;
}> | null = null;

function loadBaseInterFonts() {
  if (!cachedBaseFontsPromise) {
    cachedBaseFontsPromise = Promise.all([
      fetch('/fonts/Inter-Regular.ttf').then(async (res) => {
        if (!res.ok) throw new Error(`Inter-Regular HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      }),
      fetch('/fonts/Inter-Bold.ttf').then(async (res) => {
        if (!res.ok) throw new Error(`Inter-Bold HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      }),
    ]).then(([regular, bold]) => ({ bold, regular }));
  }

  return cachedBaseFontsPromise;
}

function OpenTypeFontPanel({
  defaultPresetId,
  switcher,
}: {
  defaultPresetId?: string;
  switcher: React.ReactNode;
}) {
  const { resolvedTheme } = useTheme();
  const fontTheme = resolvedTheme === 'dark' ? 'dark' : 'light';
  const unslopIdx = Math.max(
    0,
    GUARDRAIL_PRESETS.findIndex((p) => p.id === UNSLOP_GUARDRAIL_PACK.id)
  );
  const initialIdx = React.useMemo(() => {
    if (!defaultPresetId) return unslopIdx;
    const norm = defaultPresetId.trim().toLowerCase();
    if (norm === 'unslop') return unslopIdx;
    const found = GUARDRAIL_PRESETS.findIndex(
      (p) => p.id.toLowerCase() === norm
    );
    return found !== -1 ? found : unslopIdx;
  }, [defaultPresetId, unslopIdx]);

  const [presetIndex, setPresetIndex] = React.useState(initialIdx);
  const [enableGuardrails, setEnableGuardrails] = React.useState(true);
  const [enableMarkdown, setEnableMarkdown] = React.useState(true);
  const [enableSecrets, setEnableSecrets] = React.useState(true);
  const [customTerm, setCustomTerm] = React.useState('');
  const [extraTerms, setExtraTerms] = React.useState<readonly string[]>([]);
  const [ruleOpen, setRuleOpen] = React.useState(false);
  const [text, setText] = React.useState(FONT_TEXTAREA_INITIAL);
  const [baseFonts, setBaseFonts] = React.useState<{
    bold: Uint8Array;
    regular: Uint8Array;
  } | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [compiled, setCompiled] = React.useState<{
    compileMs: number;
    family: string;
    result: CompiledOpenTypeLensFont;
  } | null>(null);

  const compileSeqRef = React.useRef(0);
  const activePreset = GUARDRAIL_PRESETS[presetIndex] ?? UNSLOP_GUARDRAIL_PACK;

  React.useEffect(() => {
    let cancelled = false;
    loadBaseInterFonts()
      .then((fonts) => {
        if (!cancelled) setBaseFonts(fonts);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(
            error instanceof Error ? error.message : 'Failed to load base font'
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const phraseRules = React.useMemo<readonly OpenTypeLensPhraseRule[]>(() => {
    if (!enableGuardrails) return [];
    const base = extractGuardrailLensPhrases(activePreset);
    if (extraTerms.length === 0) return base;
    return [...base, { severity: 'error', terms: extraTerms }];
  }, [activePreset, enableGuardrails, extraTerms]);

  React.useEffect(() => {
    if (!baseFonts) return undefined;
    let cancelled = false;
    compileSeqRef.current += 1;
    const seq = compileSeqRef.current;
    const family = `PlateLensLive-${seq}`;
    const t0 = performance.now();
    const result = compileOpenTypeLensFont(baseFonts.regular, {
      boldTtfBytes: baseFonts.bold,
      familyName: `Plate Lens ${activePreset.id}`,
      markdown: enableMarkdown,
      phrases: phraseRules,
      secrets: enableSecrets,
      theme: fontTheme,
    });
    const compileMs = performance.now() - t0;

    const fontBuffer = new Uint8Array(result.bytes);
    const face = new FontFace(family, fontBuffer);
    face
      .load()
      .then((loaded) => {
        if (cancelled) return;
        document.fonts.add(loaded);
        setCompiled({ compileMs, family, result });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(
            error instanceof Error ? error.message : 'Font failed to load'
          );
        }
      });

    return () => {
      cancelled = true;
      document.fonts.delete(face);
    };
  }, [
    activePreset.id,
    baseFonts,
    enableMarkdown,
    enableSecrets,
    fontTheme,
    phraseRules,
  ]);

  const addCustomTerm = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = customTerm.trim();
    if (!trimmed) return;
    setExtraTerms((prev) =>
      prev.includes(trimmed) ? prev : [...prev, trimmed]
    );
    setCustomTerm('');
    setRuleOpen(false);
  };

  const downloadTtf = () => {
    if (!compiled) return;
    const blob = new Blob([new Uint8Array(compiled.result.bytes)], {
      type: 'font/ttf',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `plate-lens-${activePreset.id}.ttf`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const termCount = phraseRules.reduce(
    (sum, rule) => sum + rule.terms.length,
    0
  );

  return (
    <div className="flex flex-col gap-3 p-4" data-slot="opentype-font-panel">
      <div className="flex flex-wrap items-center gap-2">
        {switcher}
        <NativeSelect
          aria-label="Font rulepack preset"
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
        <div className="ms-auto flex flex-wrap items-center gap-1.5">
          <Popover open={ruleOpen} onOpenChange={setRuleOpen}>
            <PopoverTrigger asChild>
              <Button size="sm" variant="ghost">
                <PlusIcon />
                Add rule
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72">
              <form className="flex gap-1.5" onSubmit={addCustomTerm}>
                <Input
                  aria-label="Phrase to underline in font"
                  className="h-8"
                  placeholder="Phrase to underline"
                  value={customTerm}
                  onChange={(event) => setCustomTerm(event.target.value)}
                />
                <Button size="sm" type="submit">
                  Add
                </Button>
              </form>
            </PopoverContent>
          </Popover>
          <Button
            disabled={!compiled}
            size="sm"
            variant="default"
            onClick={downloadTtf}
          >
            <DownloadIcon />
            Download .ttf
          </Button>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="flex min-h-[360px] flex-col overflow-hidden rounded-md border bg-background">
          <div className="flex items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
            <span className="truncate font-medium text-foreground">
              Native &lt;textarea&gt; (zero JS text parsing)
            </span>
            <span className="shrink-0 tabular-nums" data-slot="font-stats">
              {compiled
                ? `${compiled.compileMs.toFixed(1)} ms · ${Math.round(compiled.result.stats.compiledBytes / 1024)} KB`
                : loadError
                  ? loadError
                  : 'Compiling .ttf...'}
            </span>
          </div>
          <textarea
            aria-label="Zero-JS OpenType font preview"
            className="min-h-[320px] w-full flex-1 resize-none bg-transparent p-4 text-[17px] leading-[1.7] text-foreground outline-none"
            data-compiled-family={compiled?.family ?? ''}
            spellCheck={false}
            style={{
              fontFamily: compiled
                ? `"${compiled.family}", sans-serif`
                : 'sans-serif',
              fontFeatureSettings: '"calt" 1, "liga" 1',
            }}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>

        <aside
          aria-label="OpenType compiler layers"
          className="flex flex-col gap-3 rounded-md border p-3"
          data-slot="font-compiler-sidebar"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Font layers</h3>
            <span className="text-xs text-muted-foreground tabular-nums">
              {compiled
                ? `${compiled.result.stats.lookups} lookups`
                : 'COLR + GSUB'}
            </span>
          </div>

          <div className="flex flex-col gap-1.5">
            <Button
              aria-pressed={enableGuardrails}
              className="h-8 justify-between px-2.5 text-xs font-normal"
              size="sm"
              type="button"
              variant={enableGuardrails ? 'secondary' : 'outline'}
              onClick={() => setEnableGuardrails((v) => !v)}
            >
              <span>Guardrail squiggles</span>
              <span className="text-muted-foreground tabular-nums">
                {enableGuardrails ? `${termCount} terms` : 'Off'}
              </span>
            </Button>
            <Button
              aria-pressed={enableMarkdown}
              className="h-8 justify-between px-2.5 text-xs font-normal"
              size="sm"
              type="button"
              variant={enableMarkdown ? 'secondary' : 'outline'}
              onClick={() => setEnableMarkdown((v) => !v)}
            >
              <span>Markdown syntax</span>
              <span className="text-muted-foreground">
                {enableMarkdown ? 'On' : 'Off'}
              </span>
            </Button>
            <Button
              aria-pressed={enableSecrets}
              className="h-8 justify-between px-2.5 text-xs font-normal"
              size="sm"
              type="button"
              variant={enableSecrets ? 'secondary' : 'outline'}
              onClick={() => setEnableSecrets((v) => !v)}
            >
              <span>Secrets blackout</span>
              <span className="text-muted-foreground">
                {enableSecrets ? 'sk_ / ghp_ / AKIA' : 'Off'}
              </span>
            </Button>
          </div>

          {extraTerms.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Custom font rules
              </span>
              <div className="flex flex-wrap gap-1">
                {extraTerms.map((term) => (
                  <button
                    key={term}
                    className="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-0.5 text-xs hover:bg-muted"
                    type="button"
                    onClick={() =>
                      setExtraTerms((prev) =>
                        prev.filter((item) => item !== term)
                      )
                    }
                  >
                    <span className="truncate">{term}</span>
                    <XIcon className="size-3 text-muted-foreground" />
                  </button>
                ))}
              </div>
            </div>
          )}

          <p className="mt-auto text-xs leading-relaxed text-muted-foreground">
            Same <code className="font-mono">GuardrailRulepack</code> compiled
            in your browser to an OpenType .ttf. Install it in Notes, Slack, VS
            Code, or any plain &lt;textarea&gt;.
          </p>
        </aside>
      </div>
    </div>
  );
}

export default function GuardrailsHost({
  defaultMode,
  defaultTab = 'guardrails',
}: {
  defaultMode?: string;
  defaultTab?: GuardrailsTab;
} = {}) {
  const normalizedTab: GuardrailsTab =
    defaultTab === 'font' || defaultTab === 'lint' ? defaultTab : 'guardrails';
  const [activeTab, setActiveTab] =
    React.useState<GuardrailsTab>(normalizedTab);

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
        <ComplianceGuardrailsPanel
          defaultPresetId={defaultMode}
          switcher={switcher}
        />
      ) : activeTab === 'font' ? (
        <OpenTypeFontPanel defaultPresetId={defaultMode} switcher={switcher} />
      ) : (
        <WritingLintPanel switcher={switcher} />
      )}
    </div>
  );
}
