import type { Descendant } from '../interfaces/node';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { isOwnedJsonValue } from './clone';
import {
  deduplicateDocumentNodes,
  type EditorDocumentShapeIssue,
  getEditorDocumentShapeIssueMessage,
  readEditorDocument,
} from './document-shape';
import { getAttachedValueRecords, type RecordStore } from './record-store';
import {
  getEditorJsonRecordEntries,
  snapshotEditorJsonValue,
} from './value-codec';

type NormalizedInitialValue = {
  children: Descendant[];
  explicit: boolean;
  meta: Record<string, unknown> | undefined;
  savedRecords: unknown;
  savedRecordStore: RecordStore | undefined;
  roots: Record<string, Descendant[]>;
};

const rejectInitialDocumentShape = (issue: EditorDocumentShapeIssue): never => {
  switch (issue.kind) {
    case 'record':
    case 'children':
    case 'missing': {
      throw new Error(
        'initialValue is invalid! Expected a list of elements or a document value with children.'
      );
    }
    case 'json': {
      throw new Error('initialValue must encode to JSON-compatible data.');
    }
    case 'field': {
      throw new Error(
        `initialValue.${issue.field} is not supported. Store application data in initialValue.meta.`
      );
    }
    case 'meta': {
      throw new Error('initialValue.meta is invalid! Expected an object.');
    }
    case 'meta-key': {
      throw new Error('initialValue.meta cannot hold the key "__proto__".');
    }
    case 'records': {
      throw new Error(
        'initialValue.records is invalid! Expected each record set to map record ids to objects.'
      );
    }
    case 'roots': {
      throw new Error('initialValue.roots is invalid! Expected an object.');
    }
    case 'primary-root': {
      throw new Error(
        'initialValue.roots.main is invalid. Use initialValue.children for the primary document.'
      );
    }
    case 'root': {
      throw new Error(
        `initialValue.roots.${issue.root} is invalid! Expected a list of elements.`
      );
    }
    case 'root-key': {
      throw new Error(getEditorDocumentShapeIssueMessage(issue));
    }
  }
};

export const normalizeEditorValue = (
  input: unknown
): NormalizedInitialValue => {
  if (input === undefined) {
    const children = Object.freeze([]) as unknown as Descendant[];

    return {
      children,
      explicit: false,
      meta: undefined,
      savedRecords: undefined,
      savedRecordStore: undefined,
      roots: Object.freeze({ [MAIN_ROOT_KEY]: children }),
    };
  }

  if (Array.isArray(input)) {
    return {
      ...deduplicateDocumentNodes(
        snapshotEditorJsonValue(input, 'initialValue') as Descendant[],
        {},
        'initialValue'
      ),
      explicit: true,
      meta: undefined,
      savedRecords: undefined,
      savedRecordStore: undefined,
    };
  }

  const value = readEditorDocument(input, rejectInitialDocumentShape);
  const children = snapshotEditorJsonValue(
    value.children,
    'initialValue.children'
  ) as Descendant[];
  const meta =
    value.meta === undefined
      ? undefined
      : (() => {
          const metaEntries = isOwnedJsonValue(value.meta)
            ? Object.entries(value.meta)
            : getEditorJsonRecordEntries(value.meta);

          if (!metaEntries) return rejectInitialDocumentShape({ kind: 'meta' });

          return Object.freeze(Object.fromEntries(metaEntries));
        })();
  const roots = Object.fromEntries(
    Object.entries(value.roots ?? {}).map(([key, root]) => [
      key,
      snapshotEditorJsonValue(
        root,
        `initialValue.roots.${key}`
      ) as Descendant[],
    ])
  );

  return {
    ...deduplicateDocumentNodes(children, roots, 'initialValue'),
    explicit: true,
    meta,
    savedRecords: value.records,
    savedRecordStore: getAttachedValueRecords(value),
  };
};
