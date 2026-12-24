'use client';

import * as React from 'react';

import {
  type CompiledOpenTypeLensFont,
  compileOpenTypeLensFont,
  extractGuardrailLensPhrases,
  type OpenTypeLensPhraseRule,
} from '@/lib/opentype-lens-compiler';
import type { GUARDRAIL_PRESETS } from '@/registry/components/editor/guardrails';

export const FONT_SIDEBAR_THREADS = [
  'Northstar OAuth fix',
  'Meridian checkout',
  'SSH 10.42.8.19 logs',
  'Release v22.14.0 plan',
] as const;

export const FONT_TEXTAREA_INITIAL = [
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

export const MAX_CUSTOM_PHRASE_LENGTH = 120;
const MAX_CUSTOM_TTF_BYTES = 10 * 1024 * 1024;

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

export function openZeroJsProofWindow(
  bytes: Uint8Array,
  text: string,
  fontTheme: 'dark' | 'light'
) {
  const b64 = bytesToBase64(bytes);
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
}

export function downloadCompiledTtf(
  bytes: Uint8Array<ArrayBuffer>,
  presetId: string,
  customFontName?: string
) {
  const blob = new Blob([bytes], { type: 'font/ttf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const slug = customFontName
    ? customFontName.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
    : 'plate-lens';
  link.download = `${slug}-${presetId}.ttf`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function useCompiledLensFont({
  activePreset,
  enableGuardrails,
  enableMarkdown,
  enableSecrets,
  enableXray,
  extraTerms,
  fontTheme,
  redactTerms,
}: {
  activePreset: (typeof GUARDRAIL_PRESETS)[number];
  enableGuardrails: boolean;
  enableMarkdown: boolean;
  enableSecrets: boolean;
  enableXray: boolean;
  extraTerms: readonly string[];
  fontTheme: 'dark' | 'light';
  redactTerms: readonly string[];
}) {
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

  const resetCustomFont = () => {
    setCustomFont(null);
    setFontFileError(null);
  };

  const termCount = phraseRules.reduce(
    (sum, rule) => sum + rule.terms.length,
    0
  );

  return {
    compiled,
    customFontName: customFont?.name,
    fontFileError,
    handleFontFile,
    loadError,
    resetCustomFont,
    termCount,
  };
}
