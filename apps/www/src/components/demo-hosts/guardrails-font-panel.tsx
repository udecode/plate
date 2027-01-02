'use client';

import { cn } from 'cn';
import {
  DownloadIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  PlusIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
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
import {
  GUARDRAIL_PRESETS,
  UNSLOP_GUARDRAIL_PACK,
} from '@/registry/components/editor/guardrails';

import {
  downloadCompiledTtf,
  FONT_SIDEBAR_THREADS,
  FONT_TEXTAREA_INITIAL,
  MAX_CUSTOM_PHRASE_LENGTH,
  openZeroJsProofWindow,
  useCompiledLensFont,
} from './guardrails-font-data';
import { FontCompilerSidebar } from './guardrails-font-sidebar';

function appendUniqueTerm(prev: readonly string[], term: string) {
  return prev.includes(term) ? prev : [...prev, term];
}

function AddPhrasePopover({
  ariaLabel,
  buttonLabel,
  icon,
  onAdd,
  placeholder,
  submitLabel,
}: {
  ariaLabel: string;
  buttonLabel: string;
  icon: React.ReactNode;
  onAdd: (term: string) => void;
  placeholder: string;
  submitLabel: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [value, setValue] = React.useState('');

  const handleSubmit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = value.trim().slice(0, MAX_CUSTOM_PHRASE_LENGTH);
    if (!trimmed) return;
    onAdd(trimmed);
    setValue('');
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button className="h-8 px-2.5 text-xs" size="sm" variant="ghost">
          {icon}
          {buttonLabel}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <form className="flex gap-1.5" onSubmit={handleSubmit}>
          <Input
            aria-label={ariaLabel}
            className="h-8"
            maxLength={MAX_CUSTOM_PHRASE_LENGTH}
            placeholder={placeholder}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          <Button size="sm" type="submit">
            {submitLabel}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function OpenTypeFontPanel({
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
  const [extraTerms, setExtraTerms] = React.useState<readonly string[]>([]);
  const [redactTerms, setRedactTerms] = React.useState<readonly string[]>([
    'Northstar',
  ]);
  const [text, setText] = React.useState(FONT_TEXTAREA_INITIAL);
  const presetPointerPickRef = React.useRef(false);
  const suppressCloseFocusRef = React.useRef(false);
  const clearSuppressCleanupRef = React.useRef<(() => void) | null>(null);

  const disarmSuppressCloseFocus = React.useCallback(() => {
    suppressCloseFocusRef.current = false;
    clearSuppressCleanupRef.current?.();
    clearSuppressCleanupRef.current = null;
  }, []);

  React.useEffect(() => disarmSuppressCloseFocus, [disarmSuppressCloseFocus]);

  const activePreset = GUARDRAIL_PRESETS[presetIndex] ?? UNSLOP_GUARDRAIL_PACK;
  const {
    compiled,
    customFontName,
    fontFileError,
    handleFontFile,
    loadError,
    resetCustomFont,
    termCount,
  } = useCompiledLensFont({
    activePreset,
    enableGuardrails,
    enableMarkdown,
    enableSecrets,
    enableXray,
    extraTerms,
    fontTheme,
    redactTerms,
  });

  return (
    <div className="flex flex-col gap-3 p-4" data-slot="opentype-font-panel">
      <div className="flex flex-wrap items-center gap-2">
        {switcher}
        <Select
          value={String(presetIndex)}
          onOpenChange={(open) => {
            if (open) {
              disarmSuppressCloseFocus();
            } else if (presetPointerPickRef.current) {
              presetPointerPickRef.current = false;
              disarmSuppressCloseFocus();
              suppressCloseFocusRef.current = true;
              const onKeyDown = () => disarmSuppressCloseFocus();
              document.addEventListener('keydown', onKeyDown, true);
              clearSuppressCleanupRef.current = () => {
                document.removeEventListener('keydown', onKeyDown, true);
              };
            }
          }}
          onValueChange={(value) => setPresetIndex(Number(value))}
        >
          <SelectTrigger
            aria-label="Font rulepack preset"
            className="h-8 min-w-0 text-xs"
            size="sm"
            onFocus={(event) => {
              if (!suppressCloseFocusRef.current) return;
              disarmSuppressCloseFocus();
              event.currentTarget.blur();
            }}
            onKeyDown={() => {
              presetPointerPickRef.current = false;
              disarmSuppressCloseFocus();
            }}
            onPointerDown={() => {
              presetPointerPickRef.current = true;
              disarmSuppressCloseFocus();
            }}
          >
            <SelectValue>{activePreset.name ?? activePreset.id}</SelectValue>
          </SelectTrigger>
          <SelectContent
            onKeyDownCapture={() => {
              presetPointerPickRef.current = false;
            }}
            onPointerDownCapture={() => {
              presetPointerPickRef.current = true;
            }}
          >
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
          <AddPhrasePopover
            ariaLabel="Client or project to black out on stream"
            buttonLabel="Hide on stream"
            icon={<EyeOffIcon className="size-3.5" />}
            placeholder="Client or project name"
            submitLabel="Hide"
            onAdd={(term) =>
              setRedactTerms((prev) => appendUniqueTerm(prev, term))
            }
          />
          <AddPhrasePopover
            ariaLabel="Phrase to underline in font"
            buttonLabel="Add rule"
            icon={<PlusIcon className="size-3.5" />}
            placeholder="Phrase to underline"
            submitLabel="Add"
            onAdd={(term) =>
              setExtraTerms((prev) => appendUniqueTerm(prev, term))
            }
          />
          <Button
            className="h-8 px-2.5 text-xs"
            disabled={!compiled}
            size="sm"
            variant="outline"
            onClick={() => {
              if (compiled) {
                openZeroJsProofWindow(compiled.result.bytes, text, fontTheme);
              }
            }}
          >
            <ExternalLinkIcon className="size-3.5" />
            0-JS window
          </Button>
          <Button
            className="h-8 px-2.5 text-xs"
            disabled={!compiled}
            size="sm"
            variant="default"
            onClick={() => {
              if (compiled) {
                downloadCompiledTtf(
                  compiled.result.bytes,
                  activePreset.id,
                  customFontName
                );
              }
            }}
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

        <FontCompilerSidebar
          customFontName={customFontName}
          enableGuardrails={enableGuardrails}
          enableMarkdown={enableMarkdown}
          enableSecrets={enableSecrets}
          enableXray={enableXray}
          extraTerms={extraTerms}
          fontFileError={fontFileError}
          lookups={compiled?.result.stats.lookups}
          onFontFile={(file) => {
            void handleFontFile(file);
          }}
          onRemoveExtraTerm={(term) =>
            setExtraTerms((prev) => prev.filter((item) => item !== term))
          }
          onRemoveRedactTerm={(term) =>
            setRedactTerms((prev) => prev.filter((item) => item !== term))
          }
          onResetCustomFont={resetCustomFont}
          onToggleGuardrails={() => setEnableGuardrails((v) => !v)}
          onToggleMarkdown={() => setEnableMarkdown((v) => !v)}
          onToggleSecrets={() => setEnableSecrets((v) => !v)}
          onToggleXray={() => setEnableXray((v) => !v)}
          redactTerms={redactTerms}
          termCount={termCount}
        />
      </div>
    </div>
  );
}
