import type { WorkspaceDocumentRecords as EditorDocumentRecords } from '../value-utils.internal';

export const readAttachedDocumentRecords = (
  document: Readonly<{ records?: EditorDocumentRecords }>
): EditorDocumentRecords | undefined => {
  const descriptor = Object.getOwnPropertyDescriptor(document, 'records');
  if (descriptor !== undefined) {
    if (Object.hasOwn(descriptor, 'value') && descriptor.value !== undefined) {
      return descriptor.value as EditorDocumentRecords;
    }
    if (descriptor.get !== undefined) return undefined;
  }
  return document.records;
};

export const deriveDocumentValue = <
  V extends Readonly<{
    children: readonly unknown[];
    records?: EditorDocumentRecords;
  }>,
>(
  document: V,
  fields: Partial<V>
): V => {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(document)) next[key] = value;
  if (!Object.hasOwn(fields, 'records')) {
    const records = readAttachedDocumentRecords(document);
    if (records !== undefined) next.records = records;
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next as V;
};
