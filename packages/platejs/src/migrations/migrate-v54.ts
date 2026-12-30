import { registerAuthored, requireAuthored } from './authored.internal';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isRange,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  type Range,
  rangeEquals,
  type Selection,
  selectionRoot,
} from './detached.internal';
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
  type MigrationSchema,
} from './schema-plugins.internal';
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
  materializeWave2ReviewProposals,
  migrateRetiredMarks,
  migrateSuggestions,
  retainedSelectionMarks,
} from './v54-review.internal';
import { migrateAst } from './v54-structure.internal';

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
  if (schema.hasAuthored) registerAuthored(target, schema);
  return { schema, target };
};
let cached: ReturnType<typeof standalone> | undefined;

const freezeDeep = (v: unknown) => {
  if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
  Object.freeze(v);
  Object.values(v).forEach(freezeDeep);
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
      nodes.forEach((n, i) => {
        const p = [...parent, i];
        if (isElementNode(n)) visit(n.children, root, p);
        else if (texts.has(n)) repeated.add(n);
        else texts.set(n, { path: p, root });
      });
    visit(after.children, MAIN_ROOT_KEY, []);
    for (const [r, c] of Object.entries(after.roots ?? {})) visit(c, r, []);
    repeated.forEach((n) => texts.delete(n));
    return (kept = texts);
  };
  const follow = (pt: Point): Point | null => {
    const root = pt.root ?? MAIN_ROOT_KEY;
    const kids = rootChildrenOf(before, root);
    const text = kids && textAt(kids, pt.path);
    const hit = text && keptTexts().get(text);
    return hit?.root === root ? { ...pt, path: hit.path } : null;
  };
  return (
    selection: Selection,
    association: StageAssociation
  ): Selection | null => {
    if (!selection || before === after) return selection;
    const anchor = isRange(selection) ? follow(selection.anchor) : null;
    const focus = isRange(selection) ? follow(selection.focus) : null;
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
    return (!anchor && !focus) || !mapped || !isRange(mapped)
      ? mapped
      : {
          ...mapped,
          anchor: anchor ?? mapped.anchor,
          focus: focus ?? mapped.focus,
        };
  };
};

const PASSES = [
  migrateInputs,
  migrateExcalidraw,
  migrateProfile,
  migrateAst,
  migrateUrls,
  migrateCodeBlocks,
] as const;

const shapeDocument = (
  ctx: Pick<DocumentMigrationContext, 'document' | 'target'>,
  initial: DocumentValue
) => {
  let document = initial;
  const stages: StageResult[] = [];
  for (const pass of PASSES) {
    const stage = pass({ ...ctx, document });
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
  const raw = input as Record<string, unknown>;
  if (raw.pendingChanges !== undefined || raw.pendingSteps !== undefined) {
    throw new TypeError(
      'migrateV54 no longer accepts removed pendingChanges or pendingSteps fields; apply pending edits before migrating.'
    );
  }

  let target: DocumentMigrationTarget;
  let schema: MigrationSchema;
  if (input.target !== undefined) {
    ({ target } = input);
    const reg = getMigrationSchema(target);
    if (!reg) {
      throw new Error(
        'A document migration requires the migration target from defineDocumentMigrations.'
      );
    }
    schema = reg;
  } else {
    const { plugins } = input as MigrateV54Input;
    ({ schema, target } = plugins?.length
      ? standalone(plugins)
      : (cached ??= standalone(defaultPlugins())));
  }

  const ctx = { document: input.document, target };
  const source = migrateRetiredMarks(ctx);
  const legacy = migrateSuggestions(source);
  const shaped = shapeDocument(ctx, source);
  const { stages } = shaped;

  const finish = (
    document: DocumentValue,
    toDoc?: (sel: Selection, assoc: StageAssociation) => Selection | null
  ): DocumentMigrationStepResult =>
    Object.freeze({
      document,
      mapRanges: ({ ranges }) =>
        ranges.map((range) => {
          let cur: Range | null = range;
          for (const st of stages) {
            if (!cur) return null;
            cur = st.mapRange ? st.mapRange(cur) : cur;
          }
          if (!cur) return null;
          const sel = { ...cur, kind: 'text' as const };
          const mapped = toDoc ? toDoc(sel, 'inward') : sel;
          return isRange(mapped)
            ? { anchor: mapped.anchor, focus: mapped.focus }
            : null;
        }),
      mapSelection: ({ selection: original }) => {
        const sel = historicalSelectionGeometry(original);
        let cur: Selection | null = sel;
        for (const st of stages) {
          if (!cur) break;
          cur = st.mapSelection ? st.mapSelection(cur) : cur;
        }
        const mapped = cur && toDoc ? toDoc(cur, 'backward') : cur;
        const marks = retainedSelectionMarks(target, original);
        const unmoved =
          mapped === sel ||
          (isRange(mapped) && isRange(sel) && rangeEquals(mapped, sel));
        if (unmoved) {
          return isTextSelection(original) && marks !== original.marks
            ? { ...original, marks }
            : original;
        }
        return landSelectionMarks(schema, mapped, marks, document);
      },
    });

  if (!legacy) return finish(assignListIdentity(target, shaped.document));

  const authored = requireAuthored(target);
  const document = authored.repair(
    schema.fitDocument(
      assignListIdentity(target, shapeDocument(ctx, legacy.review).document),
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
      {
        cause: error,
      }
    );
  }
  const materialized = materializeWave2ReviewProposals(document, schema);
  return finish(
    materialized,
    createStageMapper(schema, shaped.document, materialized)
  );
};
