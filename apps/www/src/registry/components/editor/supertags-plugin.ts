import {
  type EditorDocumentValue,
  type Reader,
  definePlugin,
  defineRecordSet,
  property,
  recordGet,
} from 'platejs';
import { projectAuthoredDocument } from 'platejs/authored';
import {
  type DocProjectionSpec,
  extractPlateDocProjection,
} from 'platejs/workspace';
import {
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  SUPERTAG_TAGS_RECORD_KEY,
  SUPERTAG_TAGS_RECORD_SET,
  type SupertagDocumentRecord,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  type WorkspaceButtonAction,
  extractSupertagDocumentState,
  normalizePropertyKey,
  normalizeSupertagId,
} from 'platejs/workspace/supertags';

export const SUPERTAG_ELEMENT_TYPE = 'supertag' as const;
export const INLINE_FORMULA_ELEMENT_TYPE = 'inlineFormula' as const;
export const ACTION_BUTTON_ELEMENT_TYPE = 'actionButton' as const;

export const supertagPropsRecordSet = defineRecordSet(
  SUPERTAG_PROPS_RECORD_SET,
  {
    fields: {
      amount: property.json(),
      budget: property.json(),
      date: property.json(),
      dueDate: property.json(),
      owner: property.json(),
      priority: property.json(),
      recording: property.json(),
      stage: property.json(),
      status: property.json(),
    },
    mutable: true,
    scope: 'document',
    unknownFields: 'preserve',
  }
);

export const supertagTagsRecordSet = defineRecordSet(SUPERTAG_TAGS_RECORD_SET, {
  fields: {
    tags: property.json(),
  },
  mutable: true,
  scope: 'document',
});

export interface SupertagNodeProps {
  readonly tag: string;
}

export interface InlineFormulaNodeProps {
  readonly expression: string;
}

export interface ActionButtonNodeProps {
  readonly action: WorkspaceButtonAction;
  readonly buttonId: string;
  readonly disableIf?: string;
  readonly label: string;
}

/**
 * Inline `#supertag` element plugin attaching composable object schemas to a
 * document while keeping canonical typed properties replicated in `#1` records.
 */
export const BaseSupertagPlugin = definePlugin(SUPERTAG_ELEMENT_TYPE, {
  schema: {
    element: {
      properties: {
        tag: property.string({ required: true }),
      },
      void: 'inline',
    },
    records: {
      [SUPERTAG_PROPS_RECORD_SET]: supertagPropsRecordSet,
      [SUPERTAG_TAGS_RECORD_SET]: supertagTagsRecordSet,
    },
  },
});

/**
 * Inline `/=` computed formula element plugin rendering bounded deterministic
 * calculations over the current document or multi-doc workspace.
 */
export const BaseInlineFormulaPlugin = definePlugin(
  INLINE_FORMULA_ELEMENT_TYPE,
  {
    schema: {
      element: {
        properties: {
          expression: property.string({ required: true }),
        },
        void: 'inline',
      },
    },
  }
);

/**
 * Inline `/button` workspace action element plugin declaring typed record or
 * supertag mutations with optional `disableIf` expressions.
 */
export const BaseActionButtonPlugin = definePlugin(ACTION_BUTTON_ELEMENT_TYPE, {
  schema: {
    element: {
      properties: {
        action: property.json({ required: true }),
        buttonId: property.string({ required: true }),
        disableIf: property.string(),
        label: property.string({ required: true }),
      },
      void: 'inline',
    },
  },
});

const projectAcceptedDoc = (
  document: EditorDocumentValue
): EditorDocumentValue => {
  try {
    const projected = projectAuthoredDocument(document, {
      projection: 'accepted',
    });
    if (projected.ok) {
      return projected.document;
    }
  } catch {
    // Fall back to canonical document when AuthoredPlugin is not installed
  }
  return document;
};

/**
 * Composes a `#6` Workspace `DocProjectionSpec` over `extractPlateDocProjection()`
 * that projects documents through `projectAuthoredDocument(..., 'accepted')`
 * before extracting canonical `#1` record + accepted inline supertags and typed
 * properties. Resolves only raw normalized tags and raw properties so registry
 * edits never leave stale defaults in cached summaries.
 */
export function createSupertagWorkspaceProjection(
  _registryOrGetter?: SupertagSchemaRegistry | (() => SupertagSchemaRegistry)
): DocProjectionSpec {
  return Object.freeze({
    compute(ctx, docId) {
      const acceptedDoc = projectAcceptedDoc(ctx.value());
      const base = extractPlateDocProjection(acceptedDoc, docId);
      const state = extractSupertagDocumentState(acceptedDoc, {
        fallbackTitle: base.title ?? String(docId),
      });

      const mergedTags = new Set<string>();
      for (const raw of base.tags ?? []) {
        const normalized = normalizeSupertagId(raw);
        if (normalized) mergedTags.add(normalized);
      }
      for (const tag of state.supertags) {
        mergedTags.add(tag);
      }

      const mergedProps: Record<string, SupertagScalarValue> = {};
      if (base.properties) {
        for (const [rawKey, rawVal] of Object.entries(base.properties)) {
          const key = normalizePropertyKey(rawKey);
          if (!key) continue;
          if (
            rawVal === null ||
            typeof rawVal === 'boolean' ||
            typeof rawVal === 'number' ||
            typeof rawVal === 'string'
          ) {
            mergedProps[key] = rawVal;
          } else if (
            Array.isArray(rawVal) &&
            rawVal.every((item) => typeof item === 'string')
          ) {
            mergedProps[key] = rawVal as readonly string[];
          }
        }
      }
      for (const [k, v] of Object.entries(state.properties)) {
        mergedProps[k] = v;
      }

      return {
        ...base,
        properties: mergedProps,
        tags: [...mergedTags].sort(),
        title: state.title || base.title,
      };
    },
  });
}

/**
 * Converts a live workspace document value into a `SupertagDocumentRecord`
 * using canonical precedence (`records > accepted inline > frontmatter`).
 */
export function extractSupertagRecordFromDocument(
  docId: string,
  document: EditorDocumentValue,
  options?: Readonly<{ collection?: string; locked?: boolean }>
): SupertagDocumentRecord {
  const acceptedDoc = projectAcceptedDoc(document);
  const state = extractSupertagDocumentState(acceptedDoc, {
    fallbackTitle: docId,
  });
  return {
    ...(options?.collection ? { collection: options.collection } : {}),
    docId,
    ...(options?.locked ? { locked: options.locked } : {}),
    properties: state.properties,
    supertags: state.supertags,
    title: state.title,
  };
}

type SupertagRecordSet = ReturnType<typeof defineRecordSet>;

export interface SupertagRecordWritableEditor extends Reader {
  readonly read: {
    readonly records: {
      readonly get: (
        set: SupertagRecordSet,
        key: string
      ) => Record<string, unknown> | undefined;
    };
  };
  readonly update: (
    fn: (tx: {
      readonly records: {
        readonly put: (
          set: SupertagRecordSet,
          key: string,
          value: Record<string, unknown>
        ) => void;
      };
    }) => void
  ) => void;
}

/**
 * Writes a typed supertag property into the document's canonical replicated
 * `#1` record set (`supertag_props._props`) inside a single undoable update.
 */
export function patchDocSupertagProperty(
  editor: SupertagRecordWritableEditor,
  field: string,
  nextValue: SupertagScalarValue
): void {
  const key = normalizePropertyKey(field);
  if (!key) return;
  const current = recordGet(
    editor,
    supertagPropsRecordSet,
    SUPERTAG_PROPS_RECORD_KEY
  );
  editor.update((tx) => {
    tx.records.put(supertagPropsRecordSet, SUPERTAG_PROPS_RECORD_KEY, {
      ...current,
      [key]: nextValue,
    });
  });
}

/**
 * Attaches or detaches a `#supertag` in the document's canonical replicated
 * `#1` record set (`supertag_tags._tags`).
 */
export function toggleDocSupertag(
  editor: SupertagRecordWritableEditor,
  rawTag: string,
  present: boolean
): void {
  const tag = normalizeSupertagId(rawTag);
  if (!tag) return;
  const current = recordGet(
    editor,
    supertagTagsRecordSet,
    SUPERTAG_TAGS_RECORD_KEY
  );
  const existing = Array.isArray(current?.tags)
    ? (current.tags as unknown[]).filter(
        (t): t is string => typeof t === 'string'
      )
    : [];
  const next = new Set(existing.map(normalizeSupertagId).filter(Boolean));
  if (present) next.add(tag);
  else next.delete(tag);
  editor.update((tx) => {
    tx.records.put(supertagTagsRecordSet, SUPERTAG_TAGS_RECORD_KEY, {
      tags: [...next].sort(),
    });
  });
}
