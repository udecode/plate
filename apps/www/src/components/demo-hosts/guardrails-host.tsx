'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  CheckIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  PlusIcon,
  UploadIcon,
  XIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { focusEditor, scrollEditorIntoView } from 'platejs';
import {
  type LintRule,
  lintMove,
  lintRange,
  lintRun,
  lintSelect,
} from 'platejs/lint';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
  { id: 'guardrails', label: 'Compliance' },
  { id: 'lint', label: 'Style lint' },
  { id: 'font', label: 'Font (.ttf)' },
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
            className="h-7 gap-2 px-2 text-xs font-medium"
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
                      const range = lintRange(editor, finding.id);

                      setOpen(false);
                      lintSelect(editor, finding.id);
                      if (range) {
                        scrollEditorIntoView(editor, range, {
                          scrollMode: 'if-needed',
                        });
                      }
                      focusEditor(editor);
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
        <Button
          aria-label="Next issue"
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          disabled={findings.length === 0}
          size="sm"
          variant="ghost"
          onClick={() => {
            lintMove(editor, 1);
            focusEditor(editor);
          }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <ArrowDownIcon className="size-3.5" />
          <span className="hidden sm:inline">Next issue</span>
          <kbd className="hidden rounded border bg-muted px-1 font-sans text-[11px] leading-4 sm:inline">
            F8
          </kbd>
        </Button>
        {fixableCount > 1 && (
          <Button
            className="h-7 px-2.5 text-xs"
            size="sm"
            variant="default"
            onClick={() => {
              setOpen(false);
              fixAllLintFindings(editor);
              focusEditor(editor);
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            Fix all
          </Button>
        )}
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
    lintRun(editor, [fillerWords, commaSpacing, terminology]);
  }, [editor]);

  return (
    <EditorRoot editor={editor}>
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {switcher}
          <SentenceLensAssist className="ms-auto h-8 px-2.5 text-xs font-medium" />
        </div>
        <div className="flex min-h-[360px] w-full flex-col overflow-hidden rounded-md border bg-background lg:h-[560px] lg:max-h-full">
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

const FONT_SIDEBAR_THREADS = [
  'Northstar OAuth fix',
  'Meridian checkout',
  'SSH 10.42.8.19 logs',
  'Release v22.14.0 plan',
] as const;

const FONT_TEXTAREA_INITIAL = [
  '# Ship OAuth fix for Northstar',
  '## Real 1.3x H1 & 1.15x H2',
  '',
  '> Never leak keys or client names.',
  '',
  'This **groundbreaking** patch will utilize `src/oauth.ts` in order to cache tokens.',
  'Export sk_test_98a7f6d5c4b3a210 · JWT: eyJhbGciOiJIUzI1NiJ9.payload',
  'Owner: sara@northstar.io · Host: 10.42.8.19 · Node: 22.14.0',
  'Skip leverage. Keep leverage ratio. ~~legacy token~~',
  'Homoglyph X-Ray: github.c\u043Em',
].join('\n');

function isTrueTypeSfnt(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const tag = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength
  ).getUint32(0, false);
  return tag === 0x00_01_00_00 || tag === 0x74_72_75_65;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x80_00;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

const MAX_CUSTOM_PHRASE_LENGTH = 120;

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
    ])
      .then(([regular, bold]) => ({ bold, regular }))
      .catch((error: unknown) => {
        cachedBaseFontsPromise = null;
        throw error;
      });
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
  const [enableXray, setEnableXray] = React.useState(true);
  const [customTerm, setCustomTerm] = React.useState('');
  const [extraTerms, setExtraTerms] = React.useState<readonly string[]>([]);
  const [redactTerm, setRedactTerm] = React.useState('');
  const [redactTerms, setRedactTerms] = React.useState<readonly string[]>([
    'Northstar',
  ]);
  const [ruleOpen, setRuleOpen] = React.useState(false);
  const [redactOpen, setRedactOpen] = React.useState(false);
  const [text, setText] = React.useState(FONT_TEXTAREA_INITIAL);
  const [baseFonts, setBaseFonts] = React.useState<{
    bold: Uint8Array;
    regular: Uint8Array;
  } | null>(null);
  const [customFont, setCustomFont] = React.useState<{
    bytes: Uint8Array;
    name: string;
  } | null>(null);
  const [fontFileError, setFontFileError] = React.useState<string | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [compiled, setCompiled] = React.useState<{
    compileMs: number;
    face: FontFace;
    family: string;
    result: CompiledOpenTypeLensFont;
  } | null>(null);

  const compileSeqRef = React.useRef(0);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const activePreset = GUARDRAIL_PRESETS[presetIndex] ?? UNSLOP_GUARDRAIL_PACK;

  React.useEffect(() => {
    let cancelled = false;
    loadBaseInterFonts()
      .then((fonts) => {
        if (!cancelled) {
          setLoadError(null);
          setBaseFonts(fonts);
        }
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

  React.useEffect(() => {
    const face = compiled?.face;
    return () => {
      if (face) document.fonts.delete(face);
    };
  }, [compiled?.face]);

  const phraseRules = React.useMemo<readonly OpenTypeLensPhraseRule[]>(() => {
    if (!enableGuardrails) return [];
    const base = extractGuardrailLensPhrases(activePreset);
    if (extraTerms.length === 0) return base;
    return [...base, { severity: 'error', terms: extraTerms }];
  }, [activePreset, enableGuardrails, extraTerms]);

  React.useEffect(() => {
    const sourceRegular = customFont?.bytes ?? baseFonts?.regular;
    if (!sourceRegular) return undefined;
    let cancelled = false;
    compileSeqRef.current += 1;
    const seq = compileSeqRef.current;
    const family = `PlateLensLive-${seq}`;

    void (async () => {
      try {
        const t0 = performance.now();
        const result = compileOpenTypeLensFont(sourceRegular, {
          boldTtfBytes: customFont ? null : (baseFonts?.bold ?? null),
          familyName: `Plate Lens ${customFont ? customFont.name : activePreset.id}`,
          markdown: enableMarkdown,
          phrases: phraseRules,
          redactPhrases: enableSecrets ? redactTerms : [],
          secrets: enableSecrets,
          theme: fontTheme,
          xray: enableXray,
        });
        const compileMs = performance.now() - t0;
        const loaded = await new FontFace(family, result.bytes).load();
        if (cancelled) return;
        document.fonts.add(loaded);
        setFontFileError(null);
        setLoadError(null);
        setCompiled({ compileMs, face: loaded, family, result });
      } catch (error: unknown) {
        if (cancelled) return;
        const message =
          error instanceof Error ? error.message : 'Failed to compile .ttf';
        if (customFont) {
          setFontFileError(message);
        } else {
          setLoadError(message);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activePreset.id,
    baseFonts,
    customFont,
    enableMarkdown,
    enableSecrets,
    enableXray,
    fontTheme,
    phraseRules,
    redactTerms,
  ]);

  const handleFontFile = async (file: File) => {
    const MAX_CUSTOM_TTF_BYTES = 10 * 1024 * 1024;
    if (file.size > MAX_CUSTOM_TTF_BYTES) {
      setFontFileError(
        'Font file is too large (10 MB maximum for custom .ttf uploads).'
      );
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!isTrueTypeSfnt(bytes)) {
      setFontFileError(
        'Only TrueType (.ttf) fonts are supported right now (OTF/WOFF2 outlines are skipped).'
      );
      return;
    }
    const displayName =
      file.name.replace(/\.ttf$/i, '').slice(0, 32) || 'Custom';
    setFontFileError(null);
    setCustomFont({ bytes, name: displayName });
  };

  const addCustomTerm = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = customTerm.trim().slice(0, MAX_CUSTOM_PHRASE_LENGTH);
    if (!trimmed) return;
    setExtraTerms((prev) =>
      prev.includes(trimmed) ? prev : [...prev, trimmed]
    );
    setCustomTerm('');
    setRuleOpen(false);
  };

  const addRedactTerm = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = redactTerm.trim().slice(0, MAX_CUSTOM_PHRASE_LENGTH);
    if (!trimmed) return;
    setRedactTerms((prev) =>
      prev.includes(trimmed) ? prev : [...prev, trimmed]
    );
    setRedactTerm('');
    setRedactOpen(false);
  };

  const openZeroJsWindow = () => {
    if (!compiled) return;
    const b64 = bytesToBase64(compiled.result.bytes);
    const isDark = fontTheme === 'dark';
    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Zero-JS OpenType Proof (0 scripts)</title>
<style>
@font-face { font-family: "PlateZeroJS"; src: url("data:font/ttf;base64,${b64}") format("truetype"); }
body { margin: 0; padding: 32px; background: ${isDark ? '#09090b' : '#ffffff'}; color: ${isDark ? '#f4f4f5' : '#0f172a'}; font-family: system-ui, sans-serif; }
p { margin: 0 0 12px; font-size: 13px; color: ${isDark ? '#a1a1aa' : '#64748b'}; }
textarea { width: 100%; height: 78vh; padding: 20px; border: 1px solid ${isDark ? '#27272a' : '#e2e8f0'}; border-radius: 10px; background: transparent; color: inherit; font-family: "PlateZeroJS", sans-serif; font-size: 20px; line-height: 1.7; font-feature-settings: "calt" 1, "liga" 1; outline: none; box-sizing: border-box; }
</style>
</head>
<body>
<p>View Source: zero &lt;script&gt; tags. Everything below is rendered purely by the compiled .ttf.</p>
<textarea spellcheck="false">${escapeHtml(text)}</textarea>
</body>
</html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const downloadTtf = () => {
    if (!compiled) return;
    const blob = new Blob([compiled.result.bytes], {
      type: 'font/ttf',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const slug = customFont
      ? customFont.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
      : 'plate-lens';
    link.download = `${slug}-${activePreset.id}.ttf`;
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
        <Select
          value={String(presetIndex)}
          onValueChange={(value) => setPresetIndex(Number(value))}
        >
          <SelectTrigger
            aria-label="Font rulepack preset"
            className="h-8 min-w-0 text-xs"
            size="sm"
          >
            <SelectValue>{activePreset.name ?? activePreset.id}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {GUARDRAIL_PRESETS.map((preset, index) => (
              <SelectItem
                key={preset.id}
                className="text-xs"
                value={String(index)}
              >
                {preset.name ?? preset.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="contents sm:ms-auto sm:flex sm:flex-wrap sm:items-center sm:gap-1.5">
          <Popover open={redactOpen} onOpenChange={setRedactOpen}>
            <PopoverTrigger asChild>
              <Button className="h-8 px-2.5 text-xs" size="sm" variant="ghost">
                <EyeOffIcon className="size-3.5" />
                Hide on stream
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72">
              <form className="flex gap-1.5" onSubmit={addRedactTerm}>
                <Input
                  aria-label="Client or project to black out on stream"
                  className="h-8"
                  maxLength={MAX_CUSTOM_PHRASE_LENGTH}
                  placeholder="Client or project name"
                  value={redactTerm}
                  onChange={(event) => setRedactTerm(event.target.value)}
                />
                <Button size="sm" type="submit">
                  Hide
                </Button>
              </form>
            </PopoverContent>
          </Popover>
          <Popover open={ruleOpen} onOpenChange={setRuleOpen}>
            <PopoverTrigger asChild>
              <Button className="h-8 px-2.5 text-xs" size="sm" variant="ghost">
                <PlusIcon className="size-3.5" />
                Add rule
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72">
              <form className="flex gap-1.5" onSubmit={addCustomTerm}>
                <Input
                  aria-label="Phrase to underline in font"
                  className="h-8"
                  maxLength={MAX_CUSTOM_PHRASE_LENGTH}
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
            className="h-8 px-2.5 text-xs"
            disabled={!compiled}
            size="sm"
            variant="outline"
            onClick={openZeroJsWindow}
          >
            <ExternalLinkIcon className="size-3.5" />
            0-JS window
          </Button>
          <Button
            className="h-8 px-2.5 text-xs"
            disabled={!compiled}
            size="sm"
            variant="default"
            onClick={downloadTtf}
          >
            <DownloadIcon className="size-3.5" />
            Download .ttf
          </Button>
        </div>
      </div>

      <div
        className="grid gap-3 lg:h-[560px] lg:grid-cols-[minmax(0,1fr)_280px]"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
          }
        }}
        onDrop={(event) => {
          const file = event.dataTransfer.files[0];
          if (!file) return;
          event.preventDefault();
          void handleFontFile(file);
        }}
      >
        <div className="flex min-h-[380px] flex-col overflow-hidden rounded-md border bg-background lg:h-full">
          <div className="flex items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
            <span className="truncate font-medium text-foreground">
              Prompt box &amp; thread sidebar (zero JS text parsing)
            </span>
            <span className="shrink-0 tabular-nums" data-slot="font-stats">
              {compiled
                ? `${compiled.compileMs.toFixed(1)} ms · ${Math.round(compiled.result.stats.compiledBytes / 1024)} KB`
                : loadError
                  ? loadError
                  : 'Compiling .ttf...'}
            </span>
          </div>
          <div className="flex flex-col sm:grid sm:min-h-0 sm:flex-1 sm:grid-cols-[205px_minmax(0,1fr)]">
            <div
              aria-label="Harness thread sidebar preview"
              className="flex flex-col gap-1 border-b bg-muted/20 p-2.5 sm:border-r sm:border-b-0"
              data-slot="streamer-sidebar-preview"
            >
              <span className="px-1.5 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                Threads
              </span>
              {FONT_SIDEBAR_THREADS.map((title, idx) => (
                <div
                  key={title}
                  className={cn(
                    'truncate rounded-md px-2 py-1.5 text-sm',
                    idx === 0
                      ? 'bg-background font-normal text-foreground shadow-xs'
                      : 'text-muted-foreground'
                  )}
                  style={{
                    fontFamily: compiled
                      ? `"${compiled.family}", sans-serif`
                      : 'sans-serif',
                    fontFeatureSettings: '"calt" 1, "liga" 1',
                  }}
                >
                  {title}
                </div>
              ))}
            </div>
            <textarea
              aria-label="Zero-JS OpenType font preview"
              className="min-h-[380px] w-full resize-none bg-transparent p-4 text-[16px] leading-[1.7] text-foreground outline-none sm:flex-1 lg:min-h-0"
              data-compiled-family={compiled?.family ?? ''}
              rows={15}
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
        </div>

        <aside
          aria-label="OpenType compiler layers"
          className="flex flex-col gap-3 rounded-md border p-3 lg:h-full"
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
              aria-pressed={enableSecrets}
              className="h-8 justify-between px-2.5 text-xs font-normal"
              size="sm"
              type="button"
              variant={enableSecrets ? 'secondary' : 'outline'}
              onClick={() => setEnableSecrets((v) => !v)}
            >
              <span>Streamer blackout</span>
              <span className="text-muted-foreground">
                {enableSecrets ? 'Keys · Email · IP' : 'Off'}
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
                {enableMarkdown ? 'H1 · H2 · Bold' : 'Off'}
              </span>
            </Button>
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
              aria-pressed={enableXray}
              className="h-8 justify-between px-2.5 text-xs font-normal"
              size="sm"
              type="button"
              variant={enableXray ? 'secondary' : 'outline'}
              onClick={() => setEnableXray((v) => !v)}
            >
              <span>Homoglyph X-Ray</span>
              <span className="text-muted-foreground">
                {enableXray ? 'Cyrillic · ZWSP' : 'Off'}
              </span>
            </Button>
          </div>

          {redactTerms.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Hidden on stream
              </span>
              <div className="flex flex-wrap gap-1">
                {redactTerms.map((term) => (
                  <button
                    key={term}
                    className="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-0.5 text-xs hover:bg-muted"
                    type="button"
                    onClick={() =>
                      setRedactTerms((prev) =>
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

          <div className="flex flex-col gap-1.5 border-t pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs text-muted-foreground">
                Base:{' '}
                <strong className="font-medium text-foreground">
                  {customFont ? customFont.name : 'Inter'}
                </strong>
              </span>
              <div className="flex items-center gap-1">
                {customFont && (
                  <Button
                    className="h-6 px-1.5 text-xs"
                    size="xs"
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setCustomFont(null);
                      setFontFileError(null);
                    }}
                  >
                    Reset
                  </Button>
                )}
                <Button
                  className="h-6 gap-1 px-2 text-xs"
                  size="xs"
                  type="button"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadIcon className="size-3" />
                  Load .ttf
                </Button>
                <input
                  ref={fileInputRef}
                  accept=".ttf,font/ttf"
                  aria-label="Load custom TrueType font"
                  className="sr-only"
                  type="file"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void handleFontFile(file);
                    event.target.value = '';
                  }}
                />
              </div>
            </div>
            {fontFileError && (
              <p className="text-xs text-destructive" role="alert">
                {fontFileError}
              </p>
            )}
          </div>

          <p className="mt-auto text-xs leading-relaxed text-muted-foreground">
            One compiled <code className="font-mono">.ttf</code> works in light
            and dark mode. Toggle <code className="font-mono">ss01</code>-
            <code className="font-mono">ss04</code> per app without swapping
            fonts.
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
      className="inline-flex h-8 max-w-full flex-nowrap items-center gap-0.5 overflow-x-auto rounded-lg border bg-muted/40 px-0.5 py-px"
      role="tablist"
    >
      {TABS.map((tab) => {
        const selected = activeTab === tab.id;
        return (
          <Button
            key={tab.id}
            aria-selected={selected}
            className={
              selected
                ? 'h-7 px-2.5'
                : 'h-7 px-2.5 text-muted-foreground hover:text-foreground'
            }
            role="tab"
            size="xs"
            type="button"
            variant={selected ? 'secondary' : 'ghost'}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </Button>
        );
      })}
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
