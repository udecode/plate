import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  ElementApi,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  type Range,
  RangeApi,
  type Selection,
  SelectionApi,
} from '../core';
import {
  type InterchangeUrlRole,
  sanitizeInterchangeUrl,
} from '../interchange';
import type {
  DocumentMigration,
  DocumentMigrationContext,
  DocumentMigrationStepResult,
  DocumentMigrationTarget,
} from './document-migrations';
import { getDocumentMigrationAuthoredCapability } from './documentMigrationAuthored.internal';
import {
  historicalSelectionGeometry,
  landSelectionMarks,
  textAt,
} from './documentMigrationSelection.internal';
import {
  getMigrationSchema,
  registerMigrationBindings,
} from './documentMigrationTarget.internal';
import { migratePlateV54Ast } from './migratePlateV54Ast.internal';
import { migratePlateV54CodeBlocks } from './migratePlateV54CodeBlocks.internal';
import { migratePlateV54Excalidraw } from './migratePlateV54Excalidraw.internal';
import { migratePlateV54Inputs } from './migratePlateV54Inputs.internal';
import { assignPlateV54ListIdentity } from './migratePlateV54ListIdentity.internal';
import { migratePlateV54Profile } from './migratePlateV54Profile.internal';
import {
  migratePlateV54RetiredMarks,
  retainedSelectionMarks,
} from './migratePlateV54RetiredMarks.internal';
import type { PlateV54StageResult } from './migratePlateV54Stage.internal';
import { migratePlateV54Suggestions } from './migratePlateV54Suggestions.internal';
import { migratePlateV54Urls } from './migratePlateV54Urls.internal';
import {
  isTextSelection,
  type CompiledMigrationSchema,
  compileMigrationSchema,
  computeDocumentChange,
  type EditorDocumentValue,
  mapDetachedSelectionThroughChange,
  readDocumentRootChildren,
  type StructuralDocumentChange,
} from './migration-schema.internal';
import {
  applyV4ChangeJsonToDocument,
  applyV4StepsToDocument,
  type V4ChangeJson,
  type V4Step,
} from './v4-lowering';

type PlateV54Shape = Readonly<{
  document: EditorDocumentValue;
  stages: readonly PlateV54StageResult[];
}>;

type StageAssociation = 'backward' | 'inward';

/** Options controlling node type names and suggestion conversion during v54 migration. */
export interface MigrateV54Options {
  readonly codeBlockType?: 'code-block' | 'codeBlock';
  readonly convertLegacySuggestions?: boolean;
  readonly hrType?: 'horizontalRule' | 'hr';
}

/** Structured input payload for migrating a v54 document and pending v4 changes. */
export interface MigrateV54Input {
  readonly document: DocumentValue;
  readonly from?: number;
  readonly legacy?: Readonly<Record<string, unknown>>;
  readonly pendingChanges?: readonly V4ChangeJson[];
  readonly pendingSteps?: readonly V4Step[];
  readonly plugins?: readonly unknown[];
  readonly target?: DocumentMigrationTarget;
  readonly to?: number;
}

/** Returns true when a URL uses an allowed safe scheme or relative path for `role`. */
export function isSafeMigrationUrl(
  raw: unknown,
  role: InterchangeUrlRole = 'navigation'
): raw is string {
  return typeof raw === 'string' && sanitizeInterchangeUrl(raw, role) !== null;
}

const DEFAULT_STANDALONE_PLUGIN_KEYS = [
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'link',
  'horizontalRule',
  'callout',
  'columnGroup',
  'column',
  'date',
  'details',
  'detailsSummary',
  'footnote',
  'footnoteDefinition',
  'image',
  'video',
  'audio',
  'file',
  'mediaEmbed',
  'mention',
  'table',
  'tableRow',
  'tableCell',
  'toc',
  'equation',
  'inlineEquation',
  'script',
  'indent',
  'list',
  'textAlign',
  'lineHeight',
  'color',
  'backgroundColor',
  'fontFamily',
  'fontSize',
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'code',
  'highlight',
  'kbd',
] as const;

let cachedStandaloneTarget:
  | Readonly<{
      schema: CompiledMigrationSchema;
      target: DocumentMigrationTarget;
    }>
  | undefined;

const getDefaultStandaloneTarget = () => {
  if (cachedStandaloneTarget) return cachedStandaloneTarget;
  const plugins = DEFAULT_STANDALONE_PLUGIN_KEYS.map((key) => ({ key }));
  const schema = compileMigrationSchema(plugins, {
    id: 'default',
    version: 54,
  });
  const target: DocumentMigrationTarget = Object.freeze({
    schema,
  });

  registerMigrationBindings(target, schema.modelBindings, schema);
  cachedStandaloneTarget = { schema, target };

  return cachedStandaloneTarget;
};

const rootEntries = (document: EditorDocumentValue) => [
  [MAIN_ROOT_KEY, document.children] as const,
  ...Object.entries(document.roots ?? {}),
];

const freezeDeep = (value: unknown) => {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {
    return;
  }
  Object.freeze(value);
  Object.values(value).forEach(freezeDeep);
};

const createStageMapper = (
  schema: CompiledMigrationSchema,
  before: EditorDocumentValue,
  after: EditorDocumentValue
) => {
  let change: StructuralDocumentChange | undefined;
  let kept: Map<Descendant, Readonly<{ path: Path; root: string }>> | undefined;
  const keptTexts = () => {
    if (kept) return kept;
    const texts = new Map<Descendant, Readonly<{ path: Path; root: string }>>();
    const repeated = new Set<Descendant>();
    const visit = (nodes: readonly Descendant[], root: string, parent: Path) =>
      nodes.forEach((node, index) => {
        const path = [...parent, index];

        if (ElementApi.isElement(node)) visit(node.children, root, path);
        else if (texts.has(node)) repeated.add(node);
        else texts.set(node, { path, root });
      });

    for (const [root, children] of rootEntries(after)) {
      visit(children, root, []);
    }
    repeated.forEach((node) => texts.delete(node));
    kept = texts;

    return texts;
  };
  const followText = (point: Point): Point | null => {
    const root = point.root ?? MAIN_ROOT_KEY;
    const children = readDocumentRootChildren(before, root);
    const text = children && textAt(children, point.path);
    const target = text && keptTexts().get(text);

    return target?.root === root ? { ...point, path: target.path } : null;
  };

  return (
    selection: Selection,
    association: StageAssociation
  ): Selection | null => {
    if (!selection || before === after) return selection;
    const anchor = RangeApi.isRange(selection)
      ? followText(selection.anchor)
      : null;
    const focus = RangeApi.isRange(selection)
      ? followText(selection.focus)
      : null;

    if (anchor && focus && RangeApi.isRange(selection)) {
      return { ...selection, anchor, focus };
    }
    if (!change) {
      freezeDeep(before);
      freezeDeep(after);
      change = computeDocumentChange(before, after);
    }
    const mapped = mapDetachedSelectionThroughChange(
      schema,
      selection,
      change,
      before,
      after,
      SelectionApi.root(selection) ?? 'main',
      { association, preferPositionMapping: true }
    );

    if ((!anchor && !focus) || !mapped || !RangeApi.isRange(mapped)) {
      return mapped;
    }

    return {
      ...mapped,
      anchor: anchor ?? mapped.anchor,
      focus: focus ?? mapped.focus,
    };
  };
};

const shapeDocument = (
  context: Pick<DocumentMigrationContext, 'document' | 'target'>,
  document: EditorDocumentValue
): PlateV54Shape => {
  const inputs = migratePlateV54Inputs({ ...context, document });
  const excalidraw = migratePlateV54Excalidraw({
    ...context,
    document: inputs.document,
  });
  const profile = migratePlateV54Profile({
    ...context,
    document: excalidraw.document,
  });
  const ast = migratePlateV54Ast({ ...context, document: profile.document });
  const urls = migratePlateV54Urls({ ...context, document: ast.document });
  const codeBlocks = migratePlateV54CodeBlocks({
    ...context,
    document: urls.document,
  });

  return Object.freeze({
    document: codeBlocks.document,
    stages: Object.freeze([inputs, excalidraw, profile, ast, urls, codeBlocks]),
  });
};

/**
 * Upgrade the frozen first-party Plate v53 document profile to v54. Links and
 * media whose stored URL the current schema rejects keep their label, caption,
 * alt text or file name as ordinary content. Also replays any pending v4 changes
 * or steps via the single v4 lowering engine.
 */
export const migrateV54: DocumentMigration &
  ((input: MigrateV54Input) => DocumentMigrationStepResult) = (
  input: DocumentMigrationContext | MigrateV54Input
): DocumentMigrationStepResult => {
  if (!input || typeof input !== 'object' || !input.document) {
    throw new Error('migrateV54 requires an input object with a document');
  }

  const baseDoc: EditorDocumentValue = input.document;
  const v4Input = input as MigrateV54Input;
  const applyPendingV4 = (doc: EditorDocumentValue): EditorDocumentValue => {
    if (
      !v4Input.pendingChanges &&
      (!v4Input.pendingSteps || v4Input.pendingSteps.length === 0)
    ) {
      return doc;
    }
    let replayed: DocumentValue = cloneValue(doc);

    if (v4Input.pendingChanges) {
      for (const change of v4Input.pendingChanges) {
        replayed = applyV4ChangeJsonToDocument(replayed, change);
      }
    }
    if (v4Input.pendingSteps && v4Input.pendingSteps.length > 0) {
      replayed = applyV4StepsToDocument(replayed, v4Input.pendingSteps);
    }

    return replayed;
  };

  let target: DocumentMigrationTarget;
  let schema: CompiledMigrationSchema;

  if (input.target !== undefined) {
    ({ target } = input);
    const registeredSchema = getMigrationSchema(target);

    if (!registeredSchema) {
      throw new Error(
        'A document migration requires the migration target from defineDocumentMigrations.'
      );
    }
    schema = registeredSchema;
  } else if (v4Input.plugins && v4Input.plugins.length > 0) {
    schema = compileMigrationSchema(v4Input.plugins, {
      id: 'default',
      version: 54,
    });
    target = Object.freeze({ schema });
    registerMigrationBindings(target, schema.modelBindings, schema);
  } else {
    const standalone = getDefaultStandaloneTarget();

    ({ schema, target } = standalone);
  }

  const stageContext = {
    document: baseDoc,
    target,
  };
  const source = migratePlateV54RetiredMarks(stageContext);
  const legacy = migratePlateV54Suggestions(source);
  const shapedSource = shapeDocument(stageContext, source);
  const { stages } = shapedSource;

  const mapThroughStages = (
    document: EditorDocumentValue,
    toDocument?: (
      selection: Selection,
      association: StageAssociation
    ) => Selection | null
  ): Pick<DocumentMigrationStepResult, 'mapRanges' | 'mapSelection'> => ({
    mapRanges: ({ ranges }) =>
      ranges.map((range) => {
        let current: Range | null = range;

        for (const stage of stages) {
          if (!current) return null;
          current = stage.mapRange ? stage.mapRange(current) : current;
        }
        if (!current) return null;
        if (!toDocument) return current;

        const mapped = toDocument(
          { ...current, kind: 'text' as const },
          'inward'
        );

        return RangeApi.isRange(mapped)
          ? { anchor: mapped.anchor, focus: mapped.focus }
          : null;
      }),
    mapSelection: ({ selection: original }) => {
      const selection = historicalSelectionGeometry(original);
      let current: Selection | null = selection;

      for (const stage of stages) {
        if (!current) break;
        current = stage.mapSelection ? stage.mapSelection(current) : current;
      }
      const mapped =
        current && toDocument ? toDocument(current, 'backward') : current;
      const marks = retainedSelectionMarks(target, original);
      const unmoved =
        mapped === selection ||
        (RangeApi.isRange(mapped) &&
          RangeApi.isRange(selection) &&
          RangeApi.equals(mapped, selection));

      if (unmoved) {
        return isTextSelection(original) && marks !== original.marks
          ? { ...original, marks }
          : original;
      }

      return landSelectionMarks(schema, mapped, marks, document);
    },
  });

  if (!legacy) {
    const document = applyPendingV4(
      assignPlateV54ListIdentity(target, shapedSource.document)
    );

    return Object.freeze({
      document,
      ...mapThroughStages(document),
    });
  }

  // Asserts the target installs the authored plugin, whose schema keeps marks.
  const authored = getDocumentMigrationAuthoredCapability(target);
  const document = authored.repair(
    schema.fitDocument(
      assignPlateV54ListIdentity(
        target,
        shapeDocument(stageContext, legacy.review).document
      ),
      { elementIds: 'mint' }
    )
  );

  if (authored.pending(document) !== legacy.changes) {
    throw new Error(
      'Plate v54 migration cannot convert legacy suggestions whose nodes the target schema reshapes.'
    );
  }
  try {
    const rejected = authored.projectDecided(document, 'accepted');

    if (!rejected.ok) throw new Error(rejected.diagnostics[0].message);
    schema.fitDocument(rejected.document, { elementIds: 'mint' });
  } catch (error) {
    throw new Error(
      'Plate v54 migration cannot convert legacy suggestions that the target schema could not reject.',
      { cause: error }
    );
  }

  return Object.freeze({
    document,
    ...mapThroughStages(
      document,
      createStageMapper(schema, shapedSource.document, document)
    ),
  });
};
