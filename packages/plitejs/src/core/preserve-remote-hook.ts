import type { EditorDocumentValue } from '../interfaces/editor';
import type { PropertyValueDescriptor } from '../interfaces/schema';
import type { DocumentChange } from './change/document-change';
import type { CompiledEditorSchema } from './schema-compiler';

export type PreserveRemoteGuardInput = Readonly<{
  acceptsPropertyValue: (
    descriptor: PropertyValueDescriptor,
    value: unknown
  ) => boolean;
  after: EditorDocumentValue;
  before: EditorDocumentValue;
  change: DocumentChange;
  internalSync?: boolean;
  origin?: string;
  replace: boolean;
  tags: ReadonlySet<string> | readonly string[];
}>;

export type PreserveRemoteGuardFn = (
  schema: CompiledEditorSchema | null | undefined,
  input: PreserveRemoteGuardInput
) => void;

let registeredGuard: PreserveRemoteGuardFn | null = null;

export const registerPreserveRemoteGuard = (
  guard: PreserveRemoteGuardFn
): void => {
  registeredGuard = guard;
};

export const runPreserveRemoteGuard = (
  schema: CompiledEditorSchema | null | undefined,
  input: PreserveRemoteGuardInput
): void => {
  if (!schema || schema.unknown !== 'preserve-remote') return;
  if (!registeredGuard) {
    throw new Error(
      'Editor schema with unknown: "preserve-remote" requires defineEditorSchema to register its local-write guard.'
    );
  }
  registeredGuard(schema, input);
};
