import { compareStrings, isRecord } from '../../internal/engine-kit';
import type { SupertagDocumentRecord } from './document';
import {
  BRACKET_PROPERTY,
  bracketPropertiesOf,
  contentsOf,
  extractSupertagDocumentState,
  frontmatterOf,
  isSkipped,
  isTextBlock,
  linePropertyOf,
  propertyTextOf,
  readSupertagFrontmatter,
} from './extract';
import { resolveEffectiveDocSchema } from './schema';
import {
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  type SupertagFieldDefinition,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  isScalarList,
  normalizePropertyKey,
} from './schema-types';

/** A document without the properties that its viewer may not read. */
export interface RedactedSupertagDocResult {
  readonly doc: SupertagDocumentRecord;
  readonly redactedFields: readonly string[];
}

/** An editor document for one viewer. It is null when its front matter cannot be read, because nobody knows then what it holds. */
export interface RedactedEditorDocumentResult {
  readonly document: unknown;
  readonly frontmatterError?: string;
  readonly ok: boolean;
  readonly redactedFields: readonly string[];
}

type CanReadField = (field: string, def?: SupertagFieldDefinition) => boolean;

/** Tells which properties a viewer may not read, and remembers the ones it was asked about. */
const viewerOf = (
  supertags: readonly string[],
  registry: SupertagSchemaRegistry,
  canReadField: CanReadField
) => {
  const { fields } = resolveEffectiveDocSchema(supertags, registry);
  const denied = new Set<string>();
  const isDenied = (key: string): boolean => {
    const def = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (canReadField(key, def)) return false;
    denied.add(key);
    return true;
  };
  return { denied, isDenied };
};
const sortedEntries = <T>(record: Readonly<Record<string, T>>) =>
  Object.entries(record).sort(([a], [b]) => compareStrings(a, b));

/** Takes the properties out of a document record that its viewer may not read. */
export const redactSupertagDocumentForViewer = (
  doc: SupertagDocumentRecord,
  registry: SupertagSchemaRegistry,
  canReadField: CanReadField
): RedactedSupertagDocResult => {
  const { denied, isDenied } = viewerOf(doc.supertags, registry, canReadField);
  const kept = sortedEntries(doc.properties).filter(
    ([key, value]) => !isDenied(key) && value !== undefined
  );
  return {
    doc: { ...doc, properties: Object.fromEntries(kept) },
    redactedFields: [...denied].sort(),
  };
};

const toYaml = (key: string, value: SupertagScalarValue): string => {
  const text = isScalarList(value)
    ? `[${value.map((item) => JSON.stringify(item)).join(', ')}]`
    : JSON.stringify(value);
  return `${key}: ${text}`;
};

/** Takes the properties out of the text, the records and the front matter of an editor document that its viewer may not read. */
export const redactEditorDocumentForViewer = (
  document: unknown,
  registry: SupertagSchemaRegistry,
  canReadField: CanReadField
): RedactedEditorDocumentResult => {
  if (!isRecord(document)) return { document, ok: true, redactedFields: [] };
  const frontmatter = frontmatterOf(document);
  const header = frontmatter && readSupertagFrontmatter(frontmatter.value);
  if (typeof header === 'string') {
    return {
      document: null,
      frontmatterError: header,
      ok: false,
      redactedFields: [],
    };
  }
  const { supertags } = extractSupertagDocumentState(document);
  const { denied, isDenied } = viewerOf(supertags, registry, canReadField);

  const redactNodes = (nodes: readonly unknown[]): unknown[] =>
    nodes.flatMap((node) => {
      if (!isRecord(node) || !Array.isArray(node.children)) return [node];
      if (isTextBlock(node.children)) {
        const text = propertyTextOf(node);
        const line = linePropertyOf(text);
        const written = [...(line ? [line] : []), ...bracketPropertiesOf(text)];
        const hidden = written.filter(({ key }) => key && isDenied(key));
        if (hidden.length > 0) return [];
      }
      return [{ ...node, children: redactNodes(node.children) }];
    });
  const redactList = (list: unknown) =>
    Array.isArray(list) ? redactNodes(list) : list;

  const next: Record<string, unknown> = { ...document };
  if ('children' in document) next.children = redactList(document.children);
  if (isRecord(document.roots)) {
    next.roots = Object.fromEntries(
      Object.entries(document.roots).map(([name, list]) => [
        name,
        redactList(list),
      ])
    );
  }
  const { records } = document;
  const rows = isRecord(records) && records[SUPERTAG_PROPS_RECORD_SET];
  const row = isRecord(rows) && rows[SUPERTAG_PROPS_RECORD_KEY];
  if (isRecord(records) && isRecord(rows) && isRecord(row)) {
    const kept = sortedEntries(row).filter(([raw]) => {
      const key = normalizePropertyKey(raw);
      if (!key) denied.add(raw);
      return key !== '' && !isDenied(key);
    });
    next.records = {
      ...records,
      [SUPERTAG_PROPS_RECORD_SET]: {
        ...rows,
        [SUPERTAG_PROPS_RECORD_KEY]: Object.fromEntries(kept),
      },
    };
  }
  if (frontmatter && header) {
    // Only what was read goes back in, so a comment cannot carry a denied value.
    const lines = [
      ...(header.title ? [toYaml('title', header.title)] : []),
      ...(header.supertags.length ? [toYaml('tags', header.supertags)] : []),
      ...sortedEntries(header.properties)
        .filter(([key]) => !isDenied(key))
        .map(([key, value]) => toYaml(key, value)),
    ];
    next.meta = {
      ...(document.meta as object),
      'markdown.frontmatter': { ...frontmatter, value: lines.join('\n') },
    };
  }
  return { document: next, ok: true, redactedFields: [...denied].sort() };
};

/** Makes the function that reads a document for a search index. It leaves out `redactKeys` and every field of the registry that is not public. */
export const createSupertagBodyTextExtractor = ({
  redactKeys,
  registry,
}: Readonly<{
  redactKeys?: ReadonlySet<string>;
  registry?: SupertagSchemaRegistry;
}> = {}): ((document: unknown) => string) => {
  const denied = new Set(
    Array.from(redactKeys ?? [], (key) => key.toLowerCase())
  );
  // From the schemas as their author wrote them, so that one in quarantine still hides its fields.
  for (const { fields } of Object.values(registry?.schemas ?? {})) {
    for (const { key, sensitivity = 'public' } of fields ?? []) {
      if (sensitivity !== 'public') {
        denied.add(normalizePropertyKey(key).toLowerCase());
      }
    }
  }
  const isDenied = (key: string) => denied.has(key.toLowerCase());
  const linesOf = (nodes: readonly unknown[]): string[] =>
    nodes.flatMap((node) => {
      if (!isRecord(node) || isSkipped(node)) return [];
      if (!Array.isArray(node.children)) return [];
      if (!isTextBlock(node.children)) return linesOf(node.children);
      const text = propertyTextOf(node).trim();
      const line = linePropertyOf(text);
      if (line?.key && isDenied(line.key)) return [];
      const kept = text
        .replaceAll(BRACKET_PROPERTY, (all, key: string) =>
          isDenied(key) ? '' : all
        )
        .trim();
      return kept ? [kept] : [];
    });
  return (document) =>
    isRecord(document) ? contentsOf(document).flatMap(linesOf).join('\n') : '';
};
