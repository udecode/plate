import { importPmDocument } from './import-pm-shared.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
} from './import-types.internal';

/** Import a ProseMirror JSON document (`{ type: 'doc', content }`) into canonical Plate v54 format. */
export function importProseMirror(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importPmDocument('prosemirror', input, options);
}
