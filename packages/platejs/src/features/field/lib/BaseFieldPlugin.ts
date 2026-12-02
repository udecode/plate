import { nanoid } from 'nanoid';

import {
  definePlugin,
  type Descendant,
  documentReplacement,
  ElementApi,
  type EditorStateView,
  type ElementOf,
  locateAt,
  type Node,
  type NodeInsertOptions,
  type NodeKey,
  property,
  schema,
  target,
  txLocate,
} from '../../../core';
import {
  claimsHistoryReplay,
  EditorRefusalError,
  type ElementPropertyWrite,
  getActiveEditorUpdateId,
  getActiveEditorUpdateTags,
  getCompiledEditorSchema,
  getEditorAuthoredDocumentCapability,
  getInternalEditorRuntimeOwner,
  getMutationVersion,
  getSnapshotVersion,
  hasAuthoredRuntime,
  isAuthoredFormatOnlyPropertyWrite,
  isDocumentView,
  isPersistedEffect,
  notifyEditorAdmissionChange,
  readEditorCommitChangesHistoryTopStep,
  readElementPropertyWrites,
  readViewPage,
  registerEditorAdmissionCheck,
  registerEditorTransactionGuard,
  type RuntimeAnyEditor,
} from '../../../facade';
import { failInvariant } from '../../../internal/failInvariant';
import { BaseLockPlugin, lockWriteExemption } from '../../lock';
import {
  carryFieldNames,
  dropFieldNames,
  type FieldAccess,
  holdsFieldNames,
  registerFieldAccessReader,
  sharedFieldLinks,
  sharedFieldNames,
} from './fieldCache.internal';
import {
  conditionGraph,
  conditionProblem,
  conditionRefs,
  conditionTargets,
  conditionTestKey,
  conditionTests,
  FIELD_KINDS,
  fieldProblems,
  fitsField,
  indexFieldNames,
  isFieldCondition,
  isFieldKind,
  isFieldName,
  isFieldOptions,
  isFieldValue,
  isMaxCount,
  isMinCount,
  nameProblems,
  unfitSettings,
} from './fieldRules.internal';

export { FIELD_TESTS, fillsField, fitsField } from './fieldRules.internal';

/** What a field collects, which fixes the shape of its value. */
export type FieldKind = (typeof FIELD_KINDS)[number];

/**
 * A value a field stores: a string, a finite number, a boolean or an array of
 * option values.
 */
export type FieldValue = boolean | number | readonly string[] | string;

/** One answer a `choice` or `multiple` field offers. The field stores `value`. */
export type FieldOption = Readonly<{ label: string; value: string }>;

/** How a condition judges the value of the field it names. */
export type FieldTest =
  | 'above'
  | 'below'
  | 'blank'
  | 'equals'
  | 'filled'
  | 'includes'
  | 'not-equals'
  | 'not-includes';

/**
 * One test on another field's answer: the field whose `fieldId` is `ref`
 * passes `test`. Every test but `filled` and `blank` compares against `value`.
 */
export type FieldConditionTest = Readonly<{
  ref: string;
  test: FieldTest;
  value?: boolean | number | string;
}>;

/**
 * When a field applies: one test on another field's answer, or a list of two
 * or more tests where every test (`all`) or any test (`any`) must hold.
 */
export type FieldCondition =
  | FieldConditionTest
  | Readonly<{ all: readonly FieldConditionTest[] }>
  | Readonly<{ any: readonly FieldConditionTest[] }>;

/**
 * What a read finds wrong with a field. `missing-target`: no field holds the
 * id its condition names. `unsupported-test`: the target's kind does not take
 * the condition's test. `invalid-value`: its value, options, `min` or `max` do
 * not fit its kind, `min` exceeds its option count or `max`, or its condition's
 * value does not fit its test or the target's kind. `condition-loop`: its
 * condition names a field whose chain of conditions leads back to it.
 * `name-conflict`: the fields of its role that share its `name` differ in kind,
 * in their options' values, in `min` or `max`, or in condition, or their
 * conditions match only through a name that has this problem or leads back to
 * theirs. `answer-conflict`: the fields of its role that share its `name` hold
 * different stored values, so an empty text and no value differ, while
 * multiple-choice selections compare without regard to order.
 */
export type FieldProblem =
  | 'answer-conflict'
  | 'condition-loop'
  | 'invalid-value'
  | 'missing-target'
  | 'name-conflict'
  | 'unsupported-test';

const optionText = (
  options: readonly FieldOption[] | undefined,
  entry: unknown
) => {
  const label = options?.find((option) => option.value === entry)?.label;

  return label?.trim() ? label : undefined;
};

const fieldText = ({
  node: { label, options, value },
}: Readonly<{
  node: Readonly<{
    label?: string;
    options?: readonly FieldOption[];
    value?: FieldValue;
  }>;
}>) => {
  const answer = Array.isArray(value)
    ? value.map((entry) => optionText(options, entry) ?? entry).join(', ')
    : (optionText(options, value) ?? String(value ?? ''));

  return answer || `[${label ?? ''}]`;
};

const FIELD_TYPE = 'field';

const initialState: {
  /**
   * The role this editor fills as, or null while authoring. While a role is
   * set, the editor refuses a local commit that writes anything besides
   * fitting or cleared answers on that role's fields, the selection, state
   * fields without `persist` and effects that neither persist nor sync to
   * peers. A peer's change always passes.
   */
  fillRole: string | null;
} = { fillRole: null };

const fieldSchemaPlugin = definePlugin(FIELD_TYPE, {
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        dropped:
          'Word keeps each field answer and drops its name and settings.',
        text: fieldText,
      },
      html: {
        decode: ({ element, preserve }) => {
          const kind = element.getAttribute('data-editor-html-field-kind');
          const label = element.getAttribute('data-editor-html-field-label');
          const role = element.getAttribute('data-editor-html-field-role');

          if (!isFieldKind(kind) || label === null || role === null) {
            return undefined;
          }

          const fieldId = element.getAttribute('data-editor-html-field-id');
          const name = element.getAttribute('data-editor-html-field-name');
          const claimIfValid = <T>(
            attribute: string,
            is: (value: unknown) => value is T
          ) => {
            let value: unknown;

            try {
              value = JSON.parse(element.getAttribute(attribute) ?? '');
            } catch {
              return undefined;
            }
            if (!is(value)) return undefined;

            preserve(attribute);

            return value;
          };
          const isJsonOne = (raw: string | null) => {
            if (raw === null) return false;

            try {
              return JSON.parse(raw) === 1;
            } catch {
              return false;
            }
          };
          const condition = claimIfValid(
            'data-editor-html-field-condition',
            isFieldCondition
          );
          const max = claimIfValid('data-editor-html-field-max', isMaxCount);
          const minOne =
            kind === 'multiple' &&
            isJsonOne(element.getAttribute('data-editor-html-field-min'));

          if (minOne) preserve('data-editor-html-field-min');

          const min = minOne
            ? undefined
            : claimIfValid('data-editor-html-field-min', isMinCount);
          const options = claimIfValid(
            'data-editor-html-field-options',
            isFieldOptions
          );
          const required = claimIfValid(
            'data-editor-html-field-required',
            (value): value is boolean => typeof value === 'boolean'
          );
          const value = claimIfValid(
            'data-editor-html-field-value',
            isFieldValue
          );
          const named = isFieldName(name);

          if (named) preserve('data-editor-html-field-name');
          preserve(
            'data-editor-html-field-id',
            'data-editor-html-field-kind',
            'data-editor-html-field-label',
            'data-editor-html-field-role'
          );

          return {
            children: [{ text: '' }],
            ...(condition === undefined ? {} : { condition }),
            ...(fieldId === null ? {} : { fieldId }),
            kind,
            label,
            ...(max === undefined ? {} : { max }),
            ...(min === undefined ? {} : { min }),
            ...(named ? { name } : {}),
            ...(options === undefined ? {} : { options }),
            ...(minOne
              ? { required: true }
              : required === undefined
                ? {}
                : { required }),
            role,
            ...(value === undefined ? {} : { value }),
          };
        },
        encode: ({ content, node, preserve }) => {
          const json = (value: unknown) =>
            value === undefined ? undefined : JSON.stringify(value);

          preserve(
            'condition',
            'fieldId',
            'kind',
            'label',
            'max',
            'min',
            'name',
            'options',
            'required',
            'role',
            'value'
          );

          return {
            attributes: {
              'data-editor-html-field-condition': json(node.condition),
              'data-editor-html-field-id': node.fieldId,
              'data-editor-html-field-kind': node.kind,
              'data-editor-html-field-label': node.label,
              'data-editor-html-field-max': json(node.max),
              'data-editor-html-field-min': json(node.min),
              'data-editor-html-field-name': node.name,
              'data-editor-html-field-options': json(node.options),
              'data-editor-html-field-required': json(node.required),
              'data-editor-html-field-role': node.role,
              'data-editor-html-field-value': json(node.value),
            },
            children: [content, { text: fieldText({ node }) }],
            tag: 'span',
          };
        },
        match: [
          { attributes: { 'data-editor-html-field-kind': true }, tag: 'span' },
        ],
      },
      markdown: {
        tag: type,
        decode: ({ node, readTagAttributes, refuse }) => {
          const rawAttrs =
            'attributes' in node && Array.isArray(node.attributes)
              ? node.attributes
              : [];
          const readAttrRaw = (attr: (typeof rawAttrs)[number]) => {
            if (attr.type !== 'mdxJsxAttribute') return undefined;
            if (typeof attr.value === 'string') return attr.value;
            if (
              typeof attr.value === 'object' &&
              attr.value !== null &&
              'value' in attr.value &&
              typeof attr.value.value === 'string'
            ) {
              return attr.value.value;
            }

            return undefined;
          };
          const parseAttrString = (raw: string | undefined) => {
            if (raw === undefined) return undefined;
            const trimmed = raw.trim();

            if (trimmed === 'multiple') return 'multiple';

            try {
              const parsed: unknown = JSON.parse(trimmed);

              return typeof parsed === 'string' ? parsed : undefined;
            } catch {
              return trimmed;
            }
          };
          const parseAttrNumber = (raw: string | undefined) => {
            if (raw === undefined) return undefined;

            try {
              const parsed: unknown = JSON.parse(raw.trim());

              return typeof parsed === 'number' ? parsed : undefined;
            } catch {
              return undefined;
            }
          };

          let lastKind: string | undefined;
          let lastMin: number | undefined;

          for (const attr of rawAttrs) {
            if (attr.type !== 'mdxJsxAttribute') continue;
            if (attr.name === 'kind') {
              lastKind = parseAttrString(readAttrRaw(attr));
            } else if (attr.name === 'min') {
              lastMin = parseAttrNumber(readAttrRaw(attr));
            }
          }

          const hasMinOne = lastKind === 'multiple' && lastMin === 1;
          const { attributes, properties } = readTagAttributes(
            hasMinOne && 'attributes' in node
              ? {
                  ...node,
                  attributes: rawAttrs.filter(
                    (attr) =>
                      !(attr.type === 'mdxJsxAttribute' && attr.name === 'min')
                  ),
                }
              : undefined
          );

          if (
            !(
              'kind' in properties &&
              'label' in properties &&
              'role' in properties
            )
          ) {
            return refuse('A field tag needs a kind, a label and a role.');
          }

          return {
            ...properties,
            ...(hasMinOne ? { required: true } : {}),
            ...(typeof attributes.fieldId === 'string'
              ? { fieldId: attributes.fieldId }
              : {}),
            children: [{ text: '' }],
            type,
          };
        },
        encode: ({ encodeAttributes, encodeNodeAttributes, node }) => ({
          attributes: [
            ...encodeNodeAttributes(),
            ...encodeAttributes({ fieldId: node.fieldId }),
          ],
          children: [],
          name: type,
          type: 'mdxJsxTextElement',
        }),
      },
      plainText: { encode: fieldText },
    }),
  initialState,
  schema: {
    element: {
      properties: {
        kind: property.enum(FIELD_KINDS, { required: true }),
        label: property.string({ required: true }),
        max: property.number({ validate: isMaxCount, validationVersion: 1 }),
        min: property.number({ validate: isMinCount, validationVersion: 1 }),
        name: property.string({ validate: isFieldName, validationVersion: 1 }),
        options: property.json({
          validate: isFieldOptions,
          validationVersion: 2,
        }),
        required: property.boolean(),
        role: property.string({ required: true }),
        value: property.json({ validate: isFieldValue, validationVersion: 2 }),
      },
      void: 'inline',
    },
    properties: {
      condition: schema.elementProperty(
        property.json({ validate: isFieldCondition, validationVersion: 3 }),
        {
          references: {
            key: 'fieldId',
            map: (condition, renamed) => {
              const mapTest = (
                entry: FieldConditionTest
              ): FieldConditionTest => ({
                ...entry,
                ref: renamed(entry.ref) ?? entry.ref,
              });

              if (Object.hasOwn(condition, 'all')) {
                const list = condition as Readonly<{
                  all: readonly FieldConditionTest[];
                }>;

                return { ...list, all: list.all.map(mapTest) };
              }
              if (Object.hasOwn(condition, 'any')) {
                const list = condition as Readonly<{
                  any: readonly FieldConditionTest[];
                }>;

                return { ...list, any: list.any.map(mapTest) };
              }

              return mapTest(condition as FieldConditionTest);
            },
          },
          target: target.types([FIELD_TYPE]),
          typeChange: 'preserve-if-allowed',
        }
      ),
      fieldId: schema.elementProperty(property.string({ generate: nanoid }), {
        landing: 'preserve',
        role: 'metadata',
        target: target.types([FIELD_TYPE]),
        typeChange: 'preserve-if-allowed',
        unique: true,
      }),
    },
  },
});

/** A field: an inline void that collects one value of its `kind`. */
export type FieldElement = ElementOf<typeof fieldSchemaPlugin>;

/** What `insert` takes: a field's kind, role and label, with its settings. */
export type FieldSettings = Omit<FieldElement, 'children' | 'fieldId' | 'type'>;

/**
 * What `update` changes. An optional setting given as `undefined` is removed.
 */
export type FieldPatch = Partial<FieldSettings>;

/**
 * A field as the plugin reads it, with what the read finds wrong with it.
 * `applies` says whether the field applies under its condition, as the field's
 * own role sees the answers the document holds. It is `null` while that
 * depends on an answer another role has not given yet, and `true` for a field
 * with no condition or with a condition that has a problem or is in a loop. A
 * condition whose target does not apply tests it as having no answer, an
 * answer that does not fit its field's kind counts as none, and an unanswered
 * checkbox of the field's own role reads as `false` while it applies.
 */
export type FieldRead = Readonly<{
  applies: boolean | null;
  fieldId: string;
  node: FieldElement;
  problems: readonly FieldProblem[];
}>;

/** One role's field values, keyed by `fieldId`. */
export type FieldSubmission = Readonly<{
  role: string;
  values: Readonly<Record<string, FieldValue>>;
}>;

const refusal = (reason: string) =>
  new TypeError(`Field write refused: ${reason}.`);

const UNKNOWN_FILL_MODE = Symbol('unknown fill mode');

/**
 * Fields: inline voids that each collect one value of a kind and hold a
 * document-wide unique `fieldId`. A field's `condition` names another field
 * by that id, so a paste that copies both names the copy.
 */
export const BaseFieldPlugin = fieldSchemaPlugin.extend(
  ({ editor, schema: { properties, type }, store }) => {
    const isField = (node: Node): node is FieldElement =>
      ElementApi.isElement(node) && node.type === type;
    const writesOnlyFieldValues = (
      writes: readonly ElementPropertyWrite[] | null
    ) =>
      writes !== null &&
      writes.every(
        ({ element, modifications }) =>
          isField(element) && modifications.every(({ key }) => key === 'value')
      );
    let topStep: {
      mode: string | null | typeof UNKNOWN_FILL_MODE;
      version: number;
    } = { mode: null, version: -1 };
    const openWrites = new WeakMap<
      object,
      { mode: string | null; switched: boolean }
    >();
    const openWriteOfThisUpdate = () => {
      const updateId = getActiveEditorUpdateId(editor);

      return updateId ? (openWrites.get(updateId) ?? null) : null;
    };
    const fieldsIn = (nodes: readonly Descendant[]): FieldElement[] =>
      nodes.flatMap((node) => {
        if (!ElementApi.isElement(node)) return [];

        const nested =
          node.children.length === 1 && !ElementApi.isElement(node.children[0])
            ? []
            : fieldsIn(node.children);

        return isField(node) ? [node, ...nested] : nested;
      });
    const documentOf = (
      state: Pick<
        EditorStateView,
        'children' | 'nodes' | 'root' | 'roots' | 'unique'
      >
    ) => {
      const heldWithKey = (fieldId: string) => {
        const holder = state.unique.holder('fieldId', fieldId);
        const node = holder && state.nodes.get(holder.key)?.[0];

        return holder && node && isField(node)
          ? ([node, holder.key] as const)
          : undefined;
      };
      const held = (fieldId: string) => heldWithKey(fieldId)?.[0];
      const page = () => readViewPage(state) ?? state.children();
      const shown = () => [
        page(),
        ...state.roots().map(({ root }) => state.root(root)),
      ];
      const listed = () => {
        const nodes = shown().flatMap(fieldsIn);
        const byId = new Map<string, FieldElement>();
        const repeated = new Set<string>();

        for (const node of nodes) {
          if (typeof node.fieldId !== 'string') continue;
          if (byId.has(node.fieldId)) repeated.add(node.fieldId);
          else byId.set(node.fieldId, node);
        }

        const lookup = (id: string) => {
          if (typeof id !== 'string') return undefined;

          return repeated.has(id) ? held(id) : (byId.get(id) ?? held(id));
        };

        return { lookup, nodes };
      };

      return { held, heldWithKey, listed };
    };
    const owner = getInternalEditorRuntimeOwner(editor);
    let countAtCommit: number | null = null;
    let afterValueWrite: {
      count: number;
      index: ReturnType<typeof indexFieldNames>;
      updateId: ReturnType<typeof getActiveEditorUpdateId>;
    } | null = null;
    const readCountAtCommit = () => {
      if (!getActiveEditorUpdateId(owner)) {
        countAtCommit = getMutationVersion(owner);
      }
    };
    const namesOfUntouchedDraft = (
      reader: RuntimeAnyEditor,
      nodes: () => readonly FieldElement[]
    ) => {
      const updateId = getActiveEditorUpdateId(reader);

      if (!updateId) return sharedFieldNames(reader, nodes);

      const count = getMutationVersion(owner);

      if (afterValueWrite?.updateId === updateId) {
        return afterValueWrite.count === count
          ? afterValueWrite.index
          : undefined;
      }

      return countAtCommit === count
        ? sharedFieldNames(reader, nodes)
        : undefined;
    };

    const readFieldRecord = (
      reader: RuntimeAnyEditor,
      state: Pick<
        EditorStateView,
        'children' | 'nodes' | 'root' | 'roots' | 'unique' | 'value'
      >,
      fieldId: string
    ) => {
      readCountAtCommit();
      const { held, heldWithKey, listed } = documentOf(state);
      const entry = heldWithKey(fieldId);

      if (!entry) return null;

      const [node, key] = entry;
      const names = (nodes: () => readonly FieldElement[]) =>
        namesOfUntouchedDraft(reader, nodes) ?? indexFieldNames(nodes());
      const link = sharedFieldLinks(reader).link(node, held);
      const read: FieldRead = {
        applies: link.applies,
        fieldId,
        node,
        problems: [
          ...fieldProblems(node, link),
          ...(node.name === undefined
            ? []
            : nameProblems(
                node,
                names(() => listed().nodes),
                held
              )),
        ],
      };

      return { key, node, read };
    };
    const readAccess = (
      reader: RuntimeAnyEditor,
      state: Pick<EditorStateView, 'value'>,
      node: FieldElement,
      key: NodeKey
    ): FieldAccess => {
      const fixed = isDocumentView(reader);
      const locked =
        !fixed &&
        reader.plugin(BaseLockPlugin).installed &&
        reader.plugin(BaseLockPlugin).read.isLocked(key);
      let waitsForReview = false;

      if (!fixed && hasAuthoredRuntime(reader)) {
        const authored = getEditorAuthoredDocumentCapability(reader);

        if (authored) {
          waitsForReview = authored
            .reviewOf(state.value(), node, getCompiledEditorSchema(reader))
            .marks.some(
              (mark) =>
                mark.kind === 'delete' ||
                (mark.kind === 'format' && mark.key === 'value')
            );
        }
      }

      return { locked, waitsForReview };
    };

    return {
      contributions: [
        lockWriteExemption.of(({ element, modifications }) => {
          if (!isField(element)) return false;

          const role = store.get('fillRole') ?? null;

          if (role !== null && element.role !== role) return false;

          return modifications.every(
            (modification) =>
              (modification.key === 'value' &&
                (modification.type === 'unset' ||
                  (modification.type === 'set' &&
                    fitsField(element, modification.value)))) ||
              (role === null &&
                isAuthoredFormatOnlyPropertyWrite(element, modification, [
                  'value',
                ]))
          );
        }),
      ],
      activate({ afterPublish, onCleanup }) {
        afterPublish(readCountAtCommit);
        onCleanup(owner.subscribeCommit(readCountAtCommit));
        onCleanup(
          registerFieldAccessReader(editor, (reader, fieldId) =>
            reader.read((state) => {
              const found = readFieldRecord(reader, state, fieldId);

              if (!found) return null;

              return {
                ...found.read,
                ...readAccess(reader, state, found.node, found.key),
              };
            })
          )
        );
        let lastFillRole = store.get('fillRole') ?? null;

        onCleanup(
          store.subscribe(() => {
            const nextFillRole = store.get('fillRole') ?? null;

            if (nextFillRole !== lastFillRole) {
              lastFillRole = nextFillRole;
              notifyEditorAdmissionChange(editor);
            }
          })
        );
        topStep = {
          mode: store.get('fillRole') ?? null,
          version: getSnapshotVersion(editor),
        };
        onCleanup(
          registerEditorAdmissionCheck(
            editor,
            ({ after, before, commit, effects }) => {
              const role = store.get('fillRole') ?? null;
              const write = openWriteOfThisUpdate();
              const refuse = (message: string) =>
                new EditorRefusalError({ reason: 'field-fill', role }, message);
              const { tags } = commit;
              const collaboration = tags.includes('collaboration');
              const switched =
                write !== null && (write.switched || write.mode !== role);

              if (switched && !collaboration) {
                throw refuse(
                  `The fill role changed from ${JSON.stringify(write.mode)} to ${JSON.stringify(role)} inside one update.`
                );
              }

              const replaces =
                commit.annotations[documentReplacement.key] === true;
              let cachedWrites:
                | readonly ElementPropertyWrite[]
                | null
                | undefined;
              const readWrites = () => {
                if (cachedWrites !== undefined) return cachedWrites;

                cachedWrites =
                  claimsHistoryReplay(commit) ||
                  effects.some(({ type: effect }) => isPersistedEffect(effect))
                    ? null
                    : readElementPropertyWrites(editor, { before, commit });

                return cachedWrites;
              };

              if (
                !collaboration &&
                !replaces &&
                !tags.includes('historic') &&
                hasAuthoredRuntime(editor)
              ) {
                const authored = getEditorAuthoredDocumentCapability(editor);

                if (
                  authored &&
                  authored.pending(before) > 0 &&
                  authored.pending(after) >= authored.pending(before)
                ) {
                  const writes = readWrites();
                  const valueWrites =
                    writes?.filter(
                      ({ element, modifications }) =>
                        isField(element) &&
                        modifications.some(({ key }) => key === 'value')
                    ) ?? [];

                  if (valueWrites.length > 0) {
                    const compiled = getCompiledEditorSchema(editor);
                    const hasPendingDelete = (targetNode: FieldElement) =>
                      authored
                        .reviewOf(before, targetNode, compiled)
                        .marks.some((mark) => mark.kind === 'delete');
                    const rejectPendingDelete = () =>
                      new EditorRefusalError(
                        { reason: 'field-fill', role },
                        'Cannot write a field answer while a pending deletion awaits review.'
                      );

                    let beforeFields:
                      | {
                          byId: Map<string, FieldElement>;
                          index: ReturnType<typeof indexFieldNames>;
                        }
                      | undefined;
                    const loadBeforeFields = () => {
                      if (beforeFields) return beforeFields;

                      const nodes: FieldElement[] = [
                        ...fieldsIn(before.children),
                        ...(before.roots
                          ? Object.values(before.roots).flatMap((rootNodes) =>
                              fieldsIn(rootNodes)
                            )
                          : []),
                      ];
                      const byId = new Map<string, FieldElement>();

                      for (const node of nodes) {
                        if (!byId.has(node.fieldId)) {
                          byId.set(node.fieldId, node);
                        }
                      }

                      beforeFields = {
                        byId,
                        index: indexFieldNames([...byId.values()]),
                      };

                      return beforeFields;
                    };

                    for (const { element } of valueWrites) {
                      const fieldNode = element as FieldElement;

                      if (hasPendingDelete(fieldNode)) {
                        throw rejectPendingDelete();
                      }
                      if (fieldNode.name !== undefined) {
                        const { byId, index } = loadBeforeFields();
                        const heldBefore = (id: string) => byId.get(id);

                        if (
                          !nameProblems(fieldNode, index, heldBefore).includes(
                            'name-conflict'
                          )
                        ) {
                          for (const id of index.byRole
                            .get(fieldNode.role)
                            ?.get(fieldNode.name) ?? []) {
                            const sibling = byId.get(id);

                            if (sibling && hasPendingDelete(sibling)) {
                              throw rejectPendingDelete();
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }

              if (role === null || collaboration) return;

              if (replaces) {
                throw refuse(
                  `A fill as ${JSON.stringify(role)} cannot replace the document.`
                );
              }

              const writes = readWrites();

              if (
                writes?.every(
                  ({ element, modifications }) =>
                    isField(element) &&
                    element.role === role &&
                    modifications.every(
                      (modification) =>
                        modification.key === 'value' &&
                        (modification.type === 'unset' ||
                          (modification.type === 'set' &&
                            fitsField(element, modification.value)))
                    )
                )
              ) {
                return;
              }

              throw refuse(
                `A fill as ${JSON.stringify(role)} changes only the values of that role's fields.`
              );
            }
          )
        );
        onCleanup(
          registerEditorTransactionGuard(
            editor,
            ({ before, commit, effects }) => {
              const role = store.get('fillRole') ?? null;
              const write = openWriteOfThisUpdate();
              const { tags } = commit;
              const switched =
                write !== null && (write.switched || write.mode !== role);
              const replaces =
                commit.annotations[documentReplacement.key] === true;
              const changesTopStep = readEditorCommitChangesHistoryTopStep(
                editor,
                before,
                commit,
                effects
              );
              const publish = changesTopStep
                ? () => {
                    if (commit.version <= topStep.version) return;

                    const mode =
                      write === null ||
                      switched ||
                      tags.includes('historic') ||
                      replaces
                        ? UNKNOWN_FILL_MODE
                        : tags.includes('history-push') ||
                            tags.includes('history-isolate') ||
                            write.mode === topStep.mode
                          ? write.mode
                          : UNKNOWN_FILL_MODE;

                    topStep = { mode, version: commit.version };
                  }
                : undefined;
              const from = getSnapshotVersion(editor);
              const writesOnlyValues = holdsFieldNames(editor)
                ? writesOnlyFieldValues(
                    readElementPropertyWrites(editor, { before, commit })
                  )
                : undefined;

              return writesOnlyValues === undefined
                ? publish
                : () => {
                    publish?.();
                    if (writesOnlyValues) {
                      carryFieldNames(editor, from, commit.version);
                    } else {
                      dropFieldNames(editor, from);
                    }
                  };
            }
          )
        );
      },
      corrections: [
        {
          event: 'properties',
          query: { type },
          correct: ({ tx }) => {
            const mode = store.get('fillRole') ?? null;
            const updateId = getActiveEditorUpdateId(editor);
            const write = updateId ? (openWrites.get(updateId) ?? null) : null;

            if (write) {
              write.switched ||= write.mode !== mode;
            } else if (updateId) {
              openWrites.set(updateId, {
                mode,
                switched: false,
              });
            }
            if (
              mode !== topStep.mode &&
              !getActiveEditorUpdateTags(editor).some((tag) =>
                [
                  'collaboration',
                  'historic',
                  'history-isolate',
                  'history-merge',
                  'history-skip',
                ].includes(tag)
              )
            ) {
              tx.tags.add('history-push');
            }
          },
        },
      ],
      read: ({ editor: reader, state }) => {
        readCountAtCommit();
        const { listed } = documentOf(state);
        const names = (nodes: () => readonly FieldElement[]) =>
          namesOfUntouchedDraft(reader, nodes) ?? indexFieldNames(nodes());

        return {
          /**
           * Every field id, in reading order, that a test in `fieldId`'s
           * condition may name without closing a loop, plus any field its
           * condition already names. Returns an empty list when no field holds
           * `fieldId`.
           */
          conditionTargets: (fieldId: string): string[] => {
            const { lookup, nodes } = listed();

            return conditionTargets(fieldId, nodes, lookup);
          },
          /**
           * The field whose `fieldId` is `fieldId`, in any root, or null when
           * no field holds it. Looks up the field, then one field for each
           * condition it follows along the chain.
           */
          field: (fieldId: string): FieldRead | null =>
            readFieldRecord(reader, state, fieldId)?.read ?? null,
          /** Every field of the document, in reading order. */
          fields: (): FieldRead[] => {
            const { lookup, nodes } = listed();
            const links = sharedFieldLinks(reader);
            const index = nodes.some(({ name }) => name !== undefined)
              ? names(() => nodes)
              : undefined;

            return nodes.map((node) => {
              const link =
                lookup(node.fieldId) === node
                  ? links.link(node, lookup)
                  : links.linkCopy(node, lookup);

              return {
                applies: link.applies,
                fieldId: node.fieldId,
                node,
                problems: [
                  ...fieldProblems(node, link),
                  ...(index ? nameProblems(node, index, lookup) : []),
                ],
              };
            });
          },
          /**
           * The `value` of each field of `role` that holds one, keyed by
           * `fieldId` and read from the field that id names, to pass to
           * `applyFieldValues`.
           */
          submission: (role: string): FieldSubmission => {
            const { lookup, nodes } = listed();
            const values: Record<string, FieldValue> = Object.create(null);

            for (const node of nodes) {
              if (
                node.role === role &&
                isFieldValue(node.value) &&
                lookup(node.fieldId) === node
              ) {
                values[node.fieldId] = node.value;
              }
            }

            return { role, values };
          },
        };
      },
      update: ({ editor: writer, tx }) => {
        const document = documentOf(tx);
        const held = (fieldId: string) => {
          const holder = tx.unique.holder('fieldId', fieldId);
          const node = holder && tx.nodes.get(holder.key)?.[0];

          return node && isField(node) ? ([node, holder.key] as const) : [];
        };
        const checkCondition = (
          condition: FieldCondition,
          before?: FieldElement,
          after?: FieldElement
        ) => {
          const prior = new Map<string, FieldProblem>();

          if (before?.condition) {
            for (const entry of conditionTests(before.condition)) {
              const problem = conditionProblem(
                entry,
                entry.ref === before.fieldId ? before : held(entry.ref)[0]
              );

              if (problem) prior.set(conditionTestKey(entry), problem);
            }
          }

          for (const entry of conditionTests(condition)) {
            const problem = conditionProblem(
              entry,
              entry.ref === after?.fieldId ? after : held(entry.ref)[0]
            );

            if (problem && prior.get(conditionTestKey(entry)) !== problem) {
              throw refusal(`its condition has ${problem}`);
            }
          }
        };

        return {
          /**
           * Insert a field and return its new `fieldId`. Throws when a value,
           * options, `min` or `max` do not fit `kind`, `min` exceeds `max`, or
           * the condition names no field, or a test or value the named field's
           * kind does not take, or the settings name a `fieldId`, or a `name`
           * that is empty, has whitespace at either end, or holds a control
           * character, a line or paragraph separator or a lone surrogate.
           */
          insert: txLocate(
            locateAt(1),
            (settings: FieldSettings, options: NodeInsertOptions = {}) => {
              if ('fieldId' in settings) {
                throw refusal('fieldId is not a setting');
              }

              const [unfit] = unfitSettings(settings);

              if (unfit) {
                throw refusal(`${unfit} does not fit a ${settings.kind} field`);
              }
              if (
                settings.condition !== undefined &&
                isFieldCondition(settings.condition)
              ) {
                checkCondition(settings.condition);
              }

              const field = tx.schema.create(type, settings);

              tx.nodes.insert(field, options);

              return (
                tx.schema.getProperty(field, properties.fieldId) ??
                failInvariant('A created field holds no fieldId.')
              );
            }
          ),
          /**
           * Change the settings or value of the field whose `fieldId` is
           * `fieldId`. Changing `kind` drops every value, options, `min` or
           * `max` the patch leaves out that the new kind no longer fits.
           * Editing `options` or `max` drops only an unfit `value` and keeps
           * `min` and `max`. A `value`, a cleared one included, also goes to
           * every other field of the same role and name, unless the field has
           * the `name-conflict` problem; no other setting does. Throws, and
           * changes nothing, when no field holds `fieldId`, a setting the
           * patch names does not fit the field's kind, the patch removes `kind`,
           * `role` or `label`, names `fieldId` or gives a `name` that `insert`
           * refuses, or its condition has a test with a problem that the same
           * test did not have before the patch (whether the patch added the
           * test or changed this field's kind or options under it), or adds a
           * ref whose chain of conditions leads back to this field. While a
           * fill role is set, a missing field or a setting that does not fit
           * refuses the whole update instead, which then returns `undefined`.
           */
          update: txLocate(false, (fieldId: string, patch: FieldPatch) => {
            if ('fieldId' in patch) throw refusal('fieldId is not a setting');

            const role = store.get('fillRole');
            const refusalForRole = (reason: string) =>
              role == null
                ? refusal(reason)
                : new EditorRefusalError(
                    { reason: 'field-fill', role },
                    `A fill as ${JSON.stringify(role)} refused: ${reason}.`
                  );
            const [field, key] = held(fieldId);

            if (!field) {
              throw refusalForRole(`no field holds ${JSON.stringify(fieldId)}`);
            }

            const next = { ...field, ...patch };
            const unfit = unfitSettings(next);
            const named = unfit.find((setting) => setting in patch);

            if (named) {
              throw refusalForRole(
                `${named} does not fit a ${next.kind} field`
              );
            }
            const reshaped =
              'kind' in patch || 'max' in patch || 'options' in patch;

            if (
              patch.condition !== undefined &&
              isFieldCondition(patch.condition)
            ) {
              checkCondition(patch.condition, field, next);

              const beforeRefs = new Set(conditionRefs(field.condition));
              const addedRefs = new Set(
                conditionRefs(patch.condition).filter(
                  (ref) => !beforeRefs.has(ref)
                )
              );

              if (
                addedRefs.size > 0 &&
                conditionGraph((id) =>
                  id === fieldId ? next : held(id)[0]
                ).reaches(next, fieldId, addedRefs)
              ) {
                throw refusal('its condition closes a loop');
              }
            } else if (
              !('condition' in patch) &&
              reshaped &&
              field.condition &&
              isFieldCondition(field.condition)
            ) {
              checkCondition(field.condition, field, next);
            }

            const valuesOnly = Object.keys(patch).every(
              (setting) => setting === 'value'
            );
            const kept =
              field.name === undefined || !valuesOnly
                ? undefined
                : namesOfUntouchedDraft(writer, () => document.listed().nodes);

            if ('value' in patch && hasAuthoredRuntime(writer)) {
              const authored = getEditorAuthoredDocumentCapability(writer);

              if (authored) {
                const compiled = getCompiledEditorSchema(writer);
                const snapshot = tx.value();
                const hasPendingDelete = (targetNode: FieldElement) =>
                  authored
                    .reviewOf(snapshot, targetNode, compiled)
                    .marks.some((mark) => mark.kind === 'delete');
                const rejectPendingDelete = () =>
                  new EditorRefusalError(
                    { reason: 'field-fill', role: role ?? null },
                    'Cannot write a field answer while a pending deletion awaits review.'
                  );

                if (hasPendingDelete(field)) {
                  throw rejectPendingDelete();
                }
                if (next.name !== undefined) {
                  const previewIndex =
                    kept ??
                    indexFieldNames(
                      document
                        .listed()
                        .nodes.map((entry) =>
                          entry.fieldId === fieldId ? next : entry
                        )
                    );
                  const previewHeld = (id: string) =>
                    id === fieldId ? next : document.held(id);

                  if (
                    !nameProblems(next, previewIndex, previewHeld).includes(
                      'name-conflict'
                    )
                  ) {
                    for (const id of previewIndex.byRole
                      .get(next.role)
                      ?.get(next.name) ?? []) {
                      if (id === fieldId) continue;

                      const [sibling] = held(id);

                      if (sibling && hasPendingDelete(sibling)) {
                        throw rejectPendingDelete();
                      }
                    }
                  }
                }
              }
            }

            const dropped = unfit.filter((setting) =>
              next.kind !== field.kind
                ? true
                : setting === 'value' && ('max' in patch || 'options' in patch)
            );

            tx.nodes.set(
              {
                ...patch,
                ...(dropped.length > 0
                  ? Object.fromEntries(
                      dropped.map((setting) => [setting, undefined])
                    )
                  : {}),
              },
              { at: key }
            );

            const written = document.held(fieldId);

            if (!('value' in patch) || written?.name === undefined) return;

            const index = kept ?? indexFieldNames(document.listed().nodes);

            if (
              !nameProblems(written, index, document.held).includes(
                'name-conflict'
              )
            ) {
              for (const id of index.byRole
                .get(written.role)
                ?.get(written.name) ?? []) {
                if (id === fieldId) continue;

                const [, at] = held(id);

                if (at) tx.nodes.set({ value: written.value }, { at });
              }
            }
            afterValueWrite = {
              count: getMutationVersion(owner),
              index,
              updateId: getActiveEditorUpdateId(writer),
            };
          }),
        };
      },
    };
  }
);
