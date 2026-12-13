import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorSnapshotUnknownRecordsPolicy,
  Value,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import { copyFields } from './change/lazy-root';
import { omitUndeclaredRecordSets } from './change/v4/record-steps';
import { V4_RECORD_META_SET, V4_REGISTER_SET } from './change/v4/types';
import { freezeOwnedJsonValue, isOwnedJsonValue } from './clone';
import { schemaHasCustomValidator } from './document-fit';
import {
  adoptDocumentJson,
  assertEditorDocumentContainers,
  deduplicateDocumentNodes,
  EDITOR_DOCUMENT_FIELDS,
  type EditorDocumentShapeIssue,
  getEditorDocumentShapeIssueMessage,
  placesEachDocumentNodeOnce,
  readDocumentRecord,
} from './document-shape';
import { getCompiledEditorSchema } from './plugin-registry';
import {
  getValueRecords,
  preserveValueRecords,
  showsValueRecords,
  showValueRecords,
  withValueRecords,
} from './record-store';

// Keyed by compiled schema: a schema change validates each document once more.
const VALIDATED_DOCUMENTS = new WeakMap<object, WeakSet<EditorDocumentValue>>();
const VALIDATED_FRAGMENTS = new WeakMap<object, WeakSet<EditorDocumentValue>>();

export const readViewDocument = (
  editor: Editor,
  input: EditorDocumentValue,
  unknownRecords?: EditorSnapshotUnknownRecordsPolicy
): EditorDocumentValue => {
  const assertOptions =
    unknownRecords === 'omit' || unknownRecords === 'preserve'
      ? { unknownRecords: 'preserve' as const }
      : unknownRecords === 'reject'
        ? { unknownRecords: 'reject' as const }
        : undefined;
  const refuseAsAssertDocument = (): never => {
    editor.read.schema.assertDocument(input, assertOptions);
    throw new TypeError(getEditorDocumentShapeIssueMessage({ kind: 'json' }));
  };

  const record = readDocumentRecord(
    input,
    EDITOR_DOCUMENT_FIELDS,
    refuseAsAssertDocument
  );

  const adopted = adoptDocumentJson(
    record,
    refuseAsAssertDocument
  ) as EditorDocumentValue;

  assertEditorDocumentContainers(adopted, refuseAsAssertDocument);

  if (placesEachDocumentNodeOnce(adopted.children, adopted.roots)) {
    return adopted;
  }

  const deduplicated = deduplicateDocumentNodes(
    adopted.children as Descendant[],
    (adopted.roots ?? {}) as Record<string, Descendant[]>
  );
  const namedRoots =
    adopted.roots === undefined
      ? undefined
      : freezeOwnedJsonValue(
          Object.fromEntries(
            Object.keys(adopted.roots).map((root) => [
              root,
              Object.hasOwn(deduplicated.roots, root)
                ? deduplicated.roots[root]
                : [],
            ])
          )
        );
  const next: EditorDocumentValue = {
    ...(adopted.meta === undefined ? {} : { meta: adopted.meta }),
    ...(adopted.records === undefined ? {} : { records: adopted.records }),
    ...(namedRoots === undefined
      ? {}
      : { roots: namedRoots as Record<string, Value> }),
    children: deduplicated.children as Value,
  };

  return preserveValueRecords(adopted, freezeOwnedJsonValue(next));
};

export const assertViewDocument = (
  editor: Editor,
  document: EditorDocumentValue,
  unknownRecords?: EditorSnapshotUnknownRecordsPolicy
) => {
  const schema = getCompiledEditorSchema(editor);
  const assertPolicy = unknownRecords === 'omit' ? 'preserve' : unknownRecords;
  const bypassCache =
    (assertPolicy === 'reject' && schema.closedLocalWrites) ||
    (assertPolicy === 'preserve' &&
      !schema.closedLocalWrites &&
      Object.keys(getValueRecords(document)).some(
        (set) =>
          set !== V4_REGISTER_SET &&
          set !== V4_RECORD_META_SET &&
          !schema.recordSets.has(set)
      ));
  const cacheable = !schemaHasCustomValidator(schema) && !bypassCache;
  let documents = cacheable ? VALIDATED_DOCUMENTS.get(schema) : undefined;

  if (documents?.has(document)) return;

  editor.read.schema.assertDocument(
    document,
    assertPolicy !== undefined ? { unknownRecords: assertPolicy } : undefined
  );

  // A caller's document can change after validation; validation registers a
  // frozen document of owned values as owned, and only that one is cached.
  if (!cacheable || !isOwnedJsonValue(document)) return;
  if (!documents) {
    documents = new WeakSet();
    VALIDATED_DOCUMENTS.set(schema, documents);
  }
  documents.add(document);
};

export const projectViewDocumentRecords = <
  TDocument extends EditorDocumentValue,
>(
  editor: Editor,
  document: TDocument
): TDocument => {
  const currentStore = getValueRecords(document);
  const projectedStore = omitUndeclaredRecordSets(
    currentStore,
    getCompiledEditorSchema(editor).recordSets
  );

  if (projectedStore === currentStore) return document;

  const base = copyFields({}, document, ['records']);
  const projected = showsValueRecords(document)
    ? showValueRecords(base, projectedStore)
    : withValueRecords(base, projectedStore);

  return freezeOwnedJsonValue(projected) as TDocument;
};

export const readViewFragment = (
  editor: Editor,
  fragment: Value
): EditorDocumentValue => {
  editor.read.schema.assertFragment(fragment);

  const adopted = adoptDocumentJson({ children: fragment }, () => {
    editor.read.schema.assertFragment(fragment);
    throw new TypeError(getEditorDocumentShapeIssueMessage({ kind: 'json' }));
  }) as EditorDocumentValue;

  if (placesEachDocumentNodeOnce(adopted.children, undefined)) {
    return adopted;
  }

  const deduplicated = deduplicateDocumentNodes(
    adopted.children as Descendant[],
    {}
  );

  return preserveValueRecords(
    adopted,
    freezeOwnedJsonValue({
      children: deduplicated.children as Value,
    })
  );
};

export const assertViewFragment = (
  editor: Editor,
  document: EditorDocumentValue
) => {
  const schema = getCompiledEditorSchema(editor);
  const cacheable = !schemaHasCustomValidator(schema);
  let fragments = cacheable ? VALIDATED_FRAGMENTS.get(schema) : undefined;

  if (fragments?.has(document)) return;

  editor.read.schema.assertFragment(document.children);

  if (!cacheable || !isOwnedJsonValue(document)) return;
  if (!fragments) {
    fragments = new WeakSet();
    VALIDATED_FRAGMENTS.set(schema, fragments);
  }
  fragments.add(document);
};

export const rejectRootSnapshot = (issue: EditorDocumentShapeIssue): never => {
  if (
    issue.kind === 'field' &&
    (issue.field === 'meta' || issue.field === 'roots')
  ) {
    throw new Error(
      'Document metadata and roots can be loaded only through the complete editor.'
    );
  }
  throw new TypeError(getEditorDocumentShapeIssueMessage(issue));
};
