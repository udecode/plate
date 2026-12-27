import { isRecord } from '../values';
import {
  INLINE_BRACKET_PROP_RE,
  INLINE_PROP_LINE_RE,
  SKIPPED_BLOCK_TYPES,
  type SupertagDocumentRecord,
  collectAcceptedTextFromElement,
  extractSupertagDocumentState,
  isUnacceptedInsertNode,
  parseStrictFrontmatterText,
  serializeFrontmatterScalar,
} from './document';
import {
  type ResolvedEffectiveDocSchema,
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  type SupertagFieldDefinition,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  normalizePropertyKey,
  resolveEffectiveDocSchema,
  resolveSupertagRegistry,
} from './schema';

/** Interface defining redacted supertag doc result in the workspace supertags schema, migration, and query engine. */
export interface RedactedSupertagDocResult {
  readonly doc: SupertagDocumentRecord;
  readonly redactedFields: readonly string[];
}

/** Interface defining redacted editor document result in the workspace supertags schema, migration, and query engine. */
export interface RedactedEditorDocumentResult {
  readonly document: unknown;
  readonly frontmatterError?: string;
  readonly ok: boolean;
  readonly redactedFields: readonly string[];
}

/** Evaluates redact supertag document for viewer in the workspace supertags schema, migration, and query engine. */
export const redactSupertagDocumentForViewer = (
  doc: SupertagDocumentRecord,
  registry: SupertagSchemaRegistry,
  canReadField: (field: string, def?: SupertagFieldDefinition) => boolean
): RedactedSupertagDocResult => {
  const effective = resolveEffectiveDocSchema(doc.supertags, registry);
  const nextProps: Record<string, SupertagScalarValue> = {};
  const redactedFields: string[] = [];

  for (const key of Object.keys(doc.properties).sort()) {
    const def = effective.fields[key];
    if (canReadField(key, def)) {
      const propVal = doc.properties[key];
      if (propVal !== undefined) {
        nextProps[key] = propVal;
      }
    } else {
      redactedFields.push(key);
    }
  }

  return {
    doc: {
      ...doc,
      properties: nextProps,
    },
    redactedFields,
  };
};

const redactInlineNodesForViewer = (
  nodes: readonly unknown[],
  effective: ResolvedEffectiveDocSchema,
  canReadField: (field: string, def?: SupertagFieldDefinition) => boolean,
  redactedSet: Set<string>
): unknown[] => {
  const out: unknown[] = [];
  for (const rawNode of nodes) {
    if (!isRecord(rawNode)) {
      out.push(rawNode);
      continue;
    }
    if (Array.isArray(rawNode.children)) {
      const hasBlockChild = rawNode.children.some(
        (child) =>
          isRecord(child) &&
          Array.isArray(child.children) &&
          child.type !== 'supertag' &&
          child.type !== 'a' &&
          child.type !== 'link'
      );
      if (!hasBlockChild) {
        const text = collectAcceptedTextFromElement(rawNode);
        const lineMatch = INLINE_PROP_LINE_RE.exec(text);
        if (lineMatch) {
          const key = normalizePropertyKey(lineMatch[1] ?? '');
          if (key && !canReadField(key, effective.fields[key])) {
            redactedSet.add(key);
            continue;
          }
        }
        INLINE_BRACKET_PROP_RE.lastIndex = 0;
        let hasDeniedBracket = false;
        let bMatch = INLINE_BRACKET_PROP_RE.exec(text);
        while (bMatch !== null) {
          const key = normalizePropertyKey(bMatch[1] ?? '');
          if (key && !canReadField(key, effective.fields[key])) {
            redactedSet.add(key);
            hasDeniedBracket = true;
          }
          bMatch = INLINE_BRACKET_PROP_RE.exec(text);
        }
        if (hasDeniedBracket) continue;
      }
      out.push({
        ...rawNode,
        children: redactInlineNodesForViewer(
          rawNode.children,
          effective,
          canReadField,
          redactedSet
        ),
      });
      continue;
    }
    out.push(rawNode);
  }
  return out;
};

/** Evaluates redact editor document for viewer in the workspace supertags schema, migration, and query engine. */
export const redactEditorDocumentForViewer = (
  document: unknown,
  registry: SupertagSchemaRegistry,
  canReadField: (field: string, def?: SupertagFieldDefinition) => boolean
): RedactedEditorDocumentResult => {
  if (!isRecord(document)) {
    return { document, ok: true, redactedFields: [] };
  }

  const extracted = extractSupertagDocumentState(document);
  if (extracted.frontmatterError) {
    return {
      document: null,
      frontmatterError: extracted.frontmatterError,
      ok: false,
      redactedFields: [],
    };
  }

  const effective = resolveEffectiveDocSchema(extracted.supertags, registry);
  const redactedSet = new Set<string>();
  const nextDoc: Record<string, unknown> = { ...document };

  // 1. Redact inline children and roots
  if (Array.isArray(document.children)) {
    nextDoc.children = redactInlineNodesForViewer(
      document.children,
      effective,
      canReadField,
      redactedSet
    );
  }
  if (isRecord(document.roots)) {
    const nextRoots: Record<string, unknown> = {};
    for (const [rootKey, rootVal] of Object.entries(document.roots)) {
      nextRoots[rootKey] = Array.isArray(rootVal)
        ? redactInlineNodesForViewer(
            rootVal,
            effective,
            canReadField,
            redactedSet
          )
        : rootVal;
    }
    nextDoc.roots = nextRoots;
  }

  // 2. Redact #1 records supertag_props
  if (isRecord(document.records)) {
    const nextRecords: Record<string, unknown> = { ...document.records };
    const propsSet = nextRecords[SUPERTAG_PROPS_RECORD_SET];
    if (isRecord(propsSet)) {
      const propsRow = propsSet[SUPERTAG_PROPS_RECORD_KEY];
      if (isRecord(propsRow)) {
        const nextRow: Record<string, unknown> = {};
        for (const key of Object.keys(propsRow).sort()) {
          const normalized = normalizePropertyKey(key);
          if (
            normalized &&
            canReadField(normalized, effective.fields[normalized])
          ) {
            nextRow[key] = propsRow[key];
          } else {
            redactedSet.add(normalized || key);
          }
        }
        nextRecords[SUPERTAG_PROPS_RECORD_SET] = {
          ...propsSet,
          [SUPERTAG_PROPS_RECORD_KEY]: nextRow,
        };
      }
    }
    nextDoc.records = nextRecords;
  }

  // 3. Redact meta['markdown.frontmatter'] by re-serializing only authorized keys
  if (
    isRecord(document.meta) &&
    isRecord(document.meta['markdown.frontmatter'])
  ) {
    const fm = document.meta['markdown.frontmatter'];
    if (typeof fm.value === 'string') {
      const parsed = parseStrictFrontmatterText(fm.value);
      if (!parsed.ok) {
        return {
          document: null,
          frontmatterError: parsed.error ?? 'Malformed frontmatter.',
          ok: false,
          redactedFields: [],
        };
      }
      const lines: string[] = [];
      if (parsed.title) {
        lines.push(`title: ${serializeFrontmatterScalar(parsed.title)}`);
      }
      if (parsed.tags.length > 0) {
        lines.push(`tags: ${serializeFrontmatterScalar(parsed.tags)}`);
      }
      for (const key of Object.keys(parsed.fields).sort()) {
        if (canReadField(key, effective.fields[key])) {
          lines.push(
            `${key}: ${serializeFrontmatterScalar(parsed.fields[key])}`
          );
        } else {
          redactedSet.add(key);
        }
      }
      nextDoc.meta = {
        ...document.meta,
        'markdown.frontmatter': {
          ...fm,
          value: lines.join('\n'),
        },
      };
    }
  }

  return {
    document: nextDoc,
    ok: true,
    redactedFields: [...redactedSet].sort(),
  };
};

/** Evaluates create supertag body text extractor in the workspace supertags schema, migration, and query engine. */
export const createSupertagBodyTextExtractor = (
  options?: Readonly<{
    redactKeys?: ReadonlySet<string>;
    registry?: SupertagSchemaRegistry;
  }>
): ((document: unknown) => string) => {
  const deniedKeys = new Set<string>();
  if (options?.redactKeys) {
    for (const k of options.redactKeys) deniedKeys.add(k.toLowerCase());
  }
  if (options?.registry) {
    const resolution = resolveSupertagRegistry(options.registry);
    for (const schema of Object.values(resolution.resolved)) {
      for (const field of Object.values(schema.fields)) {
        if (field.sensitivity !== 'public') {
          deniedKeys.add(field.key.toLowerCase());
        }
      }
    }
  }

  const collectSafeLines = (nodes: readonly unknown[], out: string[]): void => {
    for (const rawNode of nodes) {
      if (!isRecord(rawNode)) continue;
      if (isUnacceptedInsertNode(rawNode)) continue;
      const nodeType = typeof rawNode.type === 'string' ? rawNode.type : '';
      if (nodeType && SKIPPED_BLOCK_TYPES.has(nodeType)) continue;
      if (Array.isArray(rawNode.children)) {
        const hasBlockChild = rawNode.children.some(
          (child) =>
            isRecord(child) &&
            Array.isArray(child.children) &&
            child.type !== 'supertag' &&
            child.type !== 'a' &&
            child.type !== 'link'
        );
        if (!hasBlockChild) {
          let text = collectAcceptedTextFromElement(rawNode).trim();
          if (text.length === 0) continue;
          const lineMatch = INLINE_PROP_LINE_RE.exec(text);
          if (lineMatch) {
            const key = normalizePropertyKey(lineMatch[1] ?? '');
            if (key && deniedKeys.has(key.toLowerCase())) continue;
          }
          text = text.replaceAll(
            INLINE_BRACKET_PROP_RE,
            (full, rawKey: string) => {
              const key = normalizePropertyKey(rawKey);
              return key && deniedKeys.has(key.toLowerCase()) ? '' : full;
            }
          );
          if (text.trim().length > 0) out.push(text.trim());
        } else {
          collectSafeLines(rawNode.children, out);
        }
      }
    }
  };

  return (document: unknown): string => {
    if (!isRecord(document)) return '';
    const chunks: string[] = [];
    if (Array.isArray(document.children)) {
      collectSafeLines(document.children, chunks);
    }
    if (isRecord(document.roots)) {
      for (const rootKey of Object.keys(document.roots).sort()) {
        const rootVal = Object.hasOwn(document.roots, rootKey)
          ? document.roots[rootKey]
          : undefined;
        if (Array.isArray(rootVal)) collectSafeLines(rootVal, chunks);
      }
    }
    return chunks.join('\n').trim();
  };
};
