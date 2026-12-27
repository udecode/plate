import {
  MAIN_ROOT_KEY,
  isElementNode,
  isRange,
  rangeEquals,
  selectionRoot,
  type Descendant,
  type DocumentValue,
  type Path,
  type Point,
  type Range,
  type Selection,
} from '../core';
import { requireAuthored, registerAuthored } from './authored.internal';
import type {
  DocumentMigration,
  DocumentMigrationContext,
  DocumentMigrationStepResult,
  DocumentMigrationTarget,
} from './document-migrations';
import { isTextSelection, rootChildrenOf } from './envelope.internal';
import {
  compileMigrationSchema,
  defaultPlugins,
} from './migration-schema.internal';
import type { MigrationSchema } from './schema-builtins.internal';
import {
  computeDocumentChange,
  historicalSelectionGeometry,
  landSelectionMarks,
  mapDetachedSelectionThroughChange,
  textAt,
  type StructuralDocumentChange,
} from './selection.internal';
import { migrateExcalidraw } from './v54-board.internal';
import {
  migrateCodeBlocks,
  migrateInputs,
  migrateUrls,
} from './v54-content.internal';
import {
  getMigrationSchema,
  registerMigrationBindings,
  type StageResult,
} from './v54-context.internal';
import { migrateProfile } from './v54-profile.internal';
import {
  assignListIdentity,
  migrateRetiredMarks,
  migrateSuggestions,
  retainedSelectionMarks,
} from './v54-review.internal';
import { migrateAst } from './v54-structure.internal';

type PlateV54Shape = Readonly<{
  document: DocumentValue;
  stages: readonly StageResult[];
}>;

type StageAssociation = 'backward' | 'inward';

/** Options controlling node type names and suggestion conversion during v54 migration. */
export interface MigrateV54Options {
  readonly codeBlockType?: 'code-block' | 'codeBlock';
  readonly convertLegacySuggestions?: boolean;
  readonly hrType?: 'horizontalRule' | 'hr';
}

/** Structured input payload for migrating a v53/v54 document. */
export interface MigrateV54Input {
  readonly document: DocumentValue;
  readonly from?: number;
  readonly legacy?: Readonly<Record<string, unknown>>;
  readonly plugins?: readonly unknown[];
  readonly target?: DocumentMigrationTarget;
  readonly to?: number;
}

const standalone = (plugins: readonly unknown[]) => {
  const schema = compileMigrationSchema(plugins, {
    id: 'default',
    version: 54,
  });
  const target = Object.freeze({ schema });
  registerMigrationBindings(target, schema);
  if (schema.hasAuthored) {
    registerAuthored(target, schema);
  }
  return { schema, target };
};
let cached: ReturnType<typeof standalone> | undefined;
const rootEntries = (document: DocumentValue) => [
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
  schema: MigrationSchema,
  before: DocumentValue,
  after: DocumentValue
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

        if (isElementNode(node)) visit(node.children, root, path);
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
    const children = rootChildrenOf(before, root);
    const text = children && textAt(children, point.path);
    const target = text && keptTexts().get(text);

    return target?.root === root ? { ...point, path: target.path } : null;
  };

  return (
    selection: Selection,
    association: StageAssociation
  ): Selection | null => {
    if (!selection || before === after) return selection;
    const anchor = isRange(selection) ? followText(selection.anchor) : null;
    const focus = isRange(selection) ? followText(selection.focus) : null;

    if (anchor && focus && isRange(selection)) {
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
      selectionRoot(selection) ?? 'main',
      { association, preferPositionMapping: true }
    );

    if ((!anchor && !focus) || !mapped || !isRange(mapped)) return mapped;

    return {
      ...mapped,
      anchor: anchor ?? mapped.anchor,
      focus: focus ?? mapped.focus,
    };
  };
};

const shapeDocument = (
  context: Pick<DocumentMigrationContext, 'document' | 'target'>,
  initial: DocumentValue
): PlateV54Shape => {
  let document = initial;
  const stages: StageResult[] = [];
  for (const pass of [
    migrateInputs,
    migrateExcalidraw,
    migrateProfile,
    migrateAst,
    migrateUrls,
    migrateCodeBlocks,
  ]) {
    const stage = pass({ ...context, document });
    stages.push(stage);
    ({ document } = stage);
  }
  return { document, stages };
};
/**
 * Upgrade the frozen first-party Plate v53 document profile to v54. Links and
 * media whose stored URL the current schema rejects keep their label, caption,
 * alt text or file name as ordinary content.
 */
export const migrateV54: DocumentMigration &
  ((input: MigrateV54Input) => DocumentMigrationStepResult) = (
  input: DocumentMigrationContext | MigrateV54Input
): DocumentMigrationStepResult => {
  if (!input || typeof input !== 'object' || !input.document) {
    throw new Error('migrateV54 requires an input object with a document');
  }

  const rawInput = input as Record<string, unknown>;

  if (
    rawInput.pendingChanges !== undefined ||
    rawInput.pendingSteps !== undefined
  ) {
    throw new TypeError(
      'migrateV54 no longer accepts removed pendingChanges or pendingSteps fields; apply pending edits before migrating.'
    );
  }

  const baseDoc: DocumentValue = input.document;
  const standaloneInput = input as MigrateV54Input;
  let target: DocumentMigrationTarget;
  let schema: MigrationSchema;

  if (input.target !== undefined) {
    ({ target } = input);
    const registeredSchema = getMigrationSchema(target);

    if (!registeredSchema) {
      throw new Error(
        'A document migration requires the migration target from defineDocumentMigrations.'
      );
    }
    schema = registeredSchema;
  } else {
    const { plugins } = standaloneInput;
    ({ schema, target } = plugins?.length
      ? standalone(plugins)
      : (cached ??= standalone(defaultPlugins())));
  }
  const stageContext = {
    document: baseDoc,
    target,
  };
  const source = migrateRetiredMarks(stageContext);
  const legacy = migrateSuggestions(source);
  const shapedSource = shapeDocument(stageContext, source);
  const { stages } = shapedSource;

  const finish = (
    document: DocumentValue,
    toDocument?: (
      selection: Selection,
      association: StageAssociation
    ) => Selection | null
  ): DocumentMigrationStepResult => {
    const result: DocumentMigrationStepResult = {
      document,
      mapRanges: ({ ranges }) =>
        ranges.map((range) => {
          let current: Range | null = range;

          for (const stage of stages) {
            if (!current) return null;
            current = stage.mapRange ? stage.mapRange(current) : current;
          }
          if (!current) return null;
          const selection = { ...current, kind: 'text' as const };
          const mapped = toDocument
            ? toDocument(selection, 'inward')
            : selection;

          return isRange(mapped)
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
          (isRange(mapped) &&
            isRange(selection) &&
            rangeEquals(mapped, selection));

        if (unmoved) {
          return isTextSelection(original) && marks !== original.marks
            ? { ...original, marks }
            : original;
        }

        return landSelectionMarks(schema, mapped, marks, document);
      },
    };
    return Object.freeze(result);
  };

  if (!legacy) return finish(assignListIdentity(target, shapedSource.document));

  // Asserts the target installs the authored plugin, whose schema keeps marks.
  const authored = requireAuthored(target);
  const document = authored.repair(
    schema.fitDocument(
      assignListIdentity(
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

  return finish(
    document,
    createStageMapper(schema, shapedSource.document, document)
  );
};
