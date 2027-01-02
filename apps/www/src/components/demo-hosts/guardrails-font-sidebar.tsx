'use client';

import { UploadIcon, XIcon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

export function FontCompilerSidebar({
  customFontName,
  enableGuardrails,
  enableMarkdown,
  enableSecrets,
  enableXray,
  extraTerms,
  fontFileError,
  lookups,
  onFontFile,
  onRemoveExtraTerm,
  onRemoveRedactTerm,
  onResetCustomFont,
  onToggleGuardrails,
  onToggleMarkdown,
  onToggleSecrets,
  onToggleXray,
  redactTerms,
  termCount,
}: {
  customFontName?: string;
  enableGuardrails: boolean;
  enableMarkdown: boolean;
  enableSecrets: boolean;
  enableXray: boolean;
  extraTerms: readonly string[];
  fontFileError: string | null;
  lookups?: number;
  onFontFile: (file: File) => void;
  onRemoveExtraTerm: (term: string) => void;
  onRemoveRedactTerm: (term: string) => void;
  onResetCustomFont: () => void;
  onToggleGuardrails: () => void;
  onToggleMarkdown: () => void;
  onToggleSecrets: () => void;
  onToggleXray: () => void;
  redactTerms: readonly string[];
  termCount: number;
}) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  return (
    <aside
      aria-label="OpenType compiler layers"
      className="flex flex-col gap-3 rounded-md border p-3 lg:h-full"
      data-slot="font-compiler-sidebar"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Font layers</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {lookups !== undefined ? `${lookups} lookups` : 'COLR + GSUB'}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <Button
          aria-pressed={enableSecrets}
          className="h-8 justify-between px-2.5 text-xs font-normal"
          size="sm"
          type="button"
          variant={enableSecrets ? 'secondary' : 'outline'}
          onClick={onToggleSecrets}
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
          onClick={onToggleMarkdown}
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
          onClick={onToggleGuardrails}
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
          onClick={onToggleXray}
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
                onClick={() => onRemoveRedactTerm(term)}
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
                onClick={() => onRemoveExtraTerm(term)}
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
              {customFontName ?? 'Inter'}
            </strong>
          </span>
          <div className="flex items-center gap-1">
            {customFontName && (
              <Button
                className="h-6 px-1.5 text-xs"
                size="xs"
                type="button"
                variant="ghost"
                onClick={onResetCustomFont}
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
                if (file) onFontFile(file);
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
        One compiled <code className="font-mono">.ttf</code> works in light and
        dark mode. Toggle <code className="font-mono">ss01</code>-
        <code className="font-mono">ss04</code> per app without swapping fonts.
      </p>
    </aside>
  );
}
