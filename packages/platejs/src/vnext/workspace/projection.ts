import {
  cloneValue,
  type DocumentValue,
  getPlainText,
  isSafeObjectKey,
} from '../core';
import type { DocId, DocSummary } from './types';

/** Read context passed to `DocProjectionSpec.compute`. */
export interface DocProjectionReadContext {
  readonly value: () => DocumentValue;
  readonly [key: string]: unknown;
}

/** Document summary projector contract used by `Workspace` and `WorkspaceSyncServer`. */
export type DocProjectionSpec =
  | Readonly<{
      readonly compute: (
        ctx: DocProjectionReadContext,
        docId: DocId
      ) => Partial<DocSummary>;
      readonly equals?: (
        a: Partial<DocSummary>,
        b: Partial<DocSummary>
      ) => boolean;
      readonly project?: (
        doc: DocumentValue,
        docId: DocId
      ) => Partial<DocSummary>;
    }>
  | Readonly<{
      readonly compute?: (
        ctx: DocProjectionReadContext,
        docId: DocId
      ) => Partial<DocSummary>;
      readonly equals?: (
        a: Partial<DocSummary>,
        b: Partial<DocSummary>
      ) => boolean;
      readonly project: (
        doc: DocumentValue,
        docId: DocId
      ) => Partial<DocSummary>;
    }>;

export function runDocProjection(
  spec: DocProjectionSpec,
  doc: DocumentValue,
  docId: DocId
): Partial<DocSummary> {
  if (spec.project) return spec.project(doc, docId);
  if (spec.compute) return spec.compute({ value: () => doc }, docId);
  return {};
}

/** Creates the standard headless Plate document summary projector (title, bodyText, properties). */
export function createPlateDocProjection(): DocProjectionSpec {
  const project = (doc: DocumentValue, docId: DocId): Partial<DocSummary> => {
    const bodyText = Array.isArray(doc.children)
      ? getPlainText(doc.children)
      : '';
    const { meta } = doc;
    let title = '';
    if (meta && typeof meta.title === 'string') {
      ({ title } = meta);
    } else if (Array.isArray(doc.children) && doc.children.length > 0) {
      title = getPlainText([doc.children[0]]).trim().slice(0, 120);
    }
    const properties: Record<string, unknown> = {};
    if (meta && typeof meta === 'object') {
      for (const key of Object.keys(meta)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(meta, key)) continue;
        properties[key] = cloneValue(meta[key]);
      }
    }
    const tags = Array.isArray(meta?.tags)
      ? meta.tags.filter((v): v is string => typeof v === 'string')
      : [];
    const aliases = Array.isArray(meta?.aliases)
      ? meta.aliases.filter((v): v is string => typeof v === 'string')
      : [];
    return {
      aliases,
      ...(bodyText.length > 0 ? { bodyText } : {}),
      docId,
      id: docId,
      links: [],
      properties,
      tags,
      title,
    };
  };
  return {
    compute: (ctx, docId) => project(ctx.value(), docId),
    project,
  };
}
