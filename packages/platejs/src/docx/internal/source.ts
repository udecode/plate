import type { SchemaIdentity as EditorSchemaIdentity } from '../../core';
import type { BoundedDocxPackage } from './docxPackage';
import {
  cloneEditorJsonValue,
  type EditorDocumentValue,
} from './plateAdapter.internal';
import {
  type DocxSourceViolation,
  findDocxSourceViolations,
} from './sourceEligibility';
import type { DocxSourceEnvelope } from './sourceEnvelope';
import type { DocxComment, DocxImportLimits } from './types';

type DocxSourceInput = Readonly<{
  blob: Blob;
  comments: readonly DocxComment[];
  document: EditorDocumentValue;
  envelope?: DocxSourceEnvelope;
  limits: DocxImportLimits;
  schema: EditorSchemaIdentity;
}>;

export type DocxSourceLease = Readonly<DocxSourceInput>;

const sourceStates = new WeakMap<
  DocxSource,
  { lease: DocxSourceLease | null }
>();
let constructDocxSource: (input: DocxSourceInput) => DocxSource;

const cloneFrozen = <T>(value: T): T => {
  const clone = cloneEditorJsonValue(value);
  const freeze = (v: unknown): void => {
    if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
    for (const k of Reflect.ownKeys(v)) freeze(Reflect.get(v, k));
    Object.freeze(v);
  };
  freeze(clone);
  return clone;
};

/** Opaque handle to a validated source DOCX archive retained for source-preserving re-export. */
export class DocxSource {
  private constructor() {}

  static {
    constructDocxSource = (input) => {
      const source = new DocxSource();
      sourceStates.set(source, {
        lease: Object.freeze({
          blob: input.blob,
          comments: cloneFrozen(input.comments),
          document: cloneFrozen(input.document),
          ...(input.envelope ? { envelope: input.envelope } : {}),
          limits: cloneFrozen(input.limits),
          schema: cloneFrozen(input.schema),
        }),
      });
      return Object.freeze(source);
    };
  }

  dispose(): void {
    const state = sourceStates.get(this);
    if (state) state.lease = null;
  }
}

export const retainDocxSource = (
  pkg: BoundedDocxPackage,
  correspondence: Omit<DocxSourceInput, 'blob'>
):
  | Readonly<{ source: DocxSource; violation: null }>
  | Readonly<{ source: null; violation: DocxSourceViolation }> => {
  const [violation] = findDocxSourceViolations(pkg);
  return violation
    ? Object.freeze({ source: null, violation })
    : Object.freeze({
        source: constructDocxSource({ ...correspondence, blob: pkg.source }),
        violation: null,
      });
};

export const acquireDocxSource = (
  source: DocxSource
):
  | Readonly<{ lease: DocxSourceLease; ok: true }>
  | Readonly<{ ok: false; reason: 'disposed' | 'invalid' }> => {
  const state = sourceStates.get(source);
  if (!state) return Object.freeze({ ok: false, reason: 'invalid' });
  if (!state.lease) return Object.freeze({ ok: false, reason: 'disposed' });
  return Object.freeze({ lease: state.lease, ok: true });
};

export const docxSourceSchemaMatches = (
  left: EditorSchemaIdentity,
  right: EditorSchemaIdentity
) =>
  left.kind === right.kind &&
  left.fingerprint === right.fingerprint &&
  (left.kind === 'derived' ||
    (right.kind === 'named' &&
      left.id === right.id &&
      left.version === right.version));
