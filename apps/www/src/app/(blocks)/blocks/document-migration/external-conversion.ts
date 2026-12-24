import {
  detectDocumentFormat,
  importBlockNote,
  importEditorJs,
  importLexical,
  importProseMirror,
  importQuillDelta,
  importSlate,
  importTiptap,
  type ExternalDocumentFormat,
  type ImportDiagnostic,
  type ImportExternalDocumentResult,
  type ImportLossPolicy,
} from 'platejs/migrations';

import { sampleJson, type SampleVariant } from './external-import-samples';

type ImportedDocument = Extract<
  ImportExternalDocumentResult,
  { ok: true }
>['document'];

/** `pasted.format` is the explicit choice for that text, or `null` before one. */
export type ConverterSource =
  | {
      format: ExternalDocumentFormat;
      kind: 'sample';
      variant: SampleVariant;
    }
  | {
      format: ExternalDocumentFormat | null;
      kind: 'pasted';
      text: string;
    };

export type Conversion =
  | { status: 'ambiguous' | 'empty' }
  | { message: string; status: 'invalid-json' }
  | {
      /** `rejected` is the loss policy; `unreadable` fails under any policy. */
      diagnostics: readonly ImportDiagnostic[];
      format: ExternalDocumentFormat;
      status: 'rejected' | 'unreadable';
    }
  | {
      diagnostics: readonly ImportDiagnostic[];
      document: ImportedDocument;
      format: ExternalDocumentFormat;
      status: 'converted';
    };

export interface ConverterSession {
  conversion: Conversion;
  detected: ExternalDocumentFormat | null;
  /** The explicit format, else the detected one. */
  format: ExternalDocumentFormat | null;
  lossPolicy: ImportLossPolicy;
  source: ConverterSource;
  text: string;
}

const IMPORTERS = {
  blocknote: importBlockNote,
  editorjs: importEditorJs,
  lexical: importLexical,
  prosemirror: importProseMirror,
  quill: importQuillDelta,
  slate: importSlate,
  tiptap: importTiptap,
} satisfies Record<ExternalDocumentFormat, typeof importTiptap>;

const convert = (
  input: unknown,
  format: ExternalDocumentFormat,
  lossPolicy: ImportLossPolicy
): Conversion => {
  const result = IMPORTERS[format](input, { lossPolicy });
  const { diagnostics } = result;

  if (result.ok) {
    return {
      diagnostics,
      document: result.document,
      format,
      status: 'converted',
    };
  }

  const blockedByPolicy =
    lossPolicy === 'reject' &&
    IMPORTERS[format](input, { lossPolicy: 'allow' }).ok;

  return {
    diagnostics,
    format,
    status: blockedByPolicy ? 'rejected' : 'unreadable',
  };
};

/** Runs detection and import once per input change, so the document keeps its identity. */
export const openSession = (
  source: ConverterSource,
  lossPolicy: ImportLossPolicy
): ConverterSession => {
  const text =
    source.kind === 'sample'
      ? sampleJson(source.format, source.variant)
      : source.text;
  const session = {
    detected: null,
    format: source.format,
    lossPolicy,
    source,
    text,
  };

  if (!text.trim()) return { ...session, conversion: { status: 'empty' } };

  let input: unknown;

  try {
    input = JSON.parse(text);
  } catch (error) {
    return {
      ...session,
      conversion: {
        message: error instanceof Error ? error.message : String(error),
        status: 'invalid-json',
      },
    };
  }

  const detected = detectDocumentFormat(input);
  const format = source.format ?? detected;

  return {
    ...session,
    conversion: format
      ? convert(input, format, lossPolicy)
      : { status: 'ambiguous' },
    detected,
    format,
  };
};

/** Picking a format swaps an untouched sample, and reinterprets the user's own JSON. */
export const pickFormat = (
  { lossPolicy, source, text }: ConverterSession,
  format: ExternalDocumentFormat
) => {
  if (source.kind === 'sample') {
    return openSession({ ...source, format }, lossPolicy);
  }

  return openSession(
    text.trim()
      ? { ...source, format }
      : { format, kind: 'sample', variant: 'clean' },
    lossPolicy
  );
};

/** A new document drops the explicit format; an edit to the current one keeps it. */
export const editText = (
  { lossPolicy, source }: ConverterSession,
  text: string,
  { isNewDocument }: { isNewDocument: boolean }
) =>
  openSession(
    { format: isNewDocument ? null : source.format, kind: 'pasted', text },
    lossPolicy
  );
