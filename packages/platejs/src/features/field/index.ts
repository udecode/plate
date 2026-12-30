import {
  type Change,
  contributionFacet,
  definePlugin,
  type Doc,
  domElementSpecFacet,
  draw,
  type Editor,
  editorOf,
  type EditorState,
  elementOf,
  type ElementNode,
  facet,
  getPluginStore,
  hasPlugin,
  InsertSlice,
  invariantFacet,
  isElementNode,
  type Json,
  lifecycleFacet,
  type NodeJSON,
  type NodeKey,
  nodeSchema,
  override,
  pluginOptions,
  pluginStoreFacet,
  point,
  type Point,
  provide,
  rangeOf,
  replace,
  select,
  selectionOf,
  setProps,
  span,
  type StateStore,
  type Transaction,
  transferFacet,
} from '../../core';
import { widthOfAll } from '../../core/read';
import { hostOf } from '../../core/reader';
import { selectionRoot } from '../../core/tree-selection';
import { isLocked, lockWriteExemption } from '../lock';
import {
  applyFieldValues,
  fieldSubmission,
  readFieldAnswers,
  readFields,
  startFieldValues,
} from './applyFieldValues';
import {
  buildFieldCodecFacets,
  collectDocFieldIds,
  nextFieldId,
  remapCollidingFieldDocument,
} from './codecs.internal';
import {
  readFieldWithAccess,
  registerFieldAccessReader,
} from './fieldCache.internal';
import { assertPreservedFieldIds, extractFieldManifest } from './fieldManifest';
import {
  conditionGraph,
  conditionRefs,
  conditionTargets,
  FIELD_KINDS,
  FIELD_TESTS,
  fieldLinks,
  fieldProblems,
  fillsField,
  fitsField,
  indexFieldNames,
  isFieldCondition,
  isFieldKind,
  isFieldName,
  nameProblems,
  sameFieldValue,
  unfitSettings,
} from './fieldRules.internal';
import type {
  FieldAccess,
  FieldAnswer,
  FieldApplyResult,
  FieldCondition,
  FieldConditionTest,
  FieldElement,
  FieldKind,
  FieldManifestEntry,
  FieldOption,
  FieldPatch,
  FieldPluginOptions,
  FieldPreservationViolation,
  FieldProblem,
  FieldRead,
  FieldRefusal,
  FieldSettings,
  FieldShape,
  FieldSubmission,
  FieldTest,
  FieldValue,
} from './fieldTypes';

export {
  applyFieldValues,
  assertPreservedFieldIds,
  extractFieldManifest,
  FIELD_KINDS,
  FIELD_TESTS,
  fieldSubmission,
  fillsField,
  fitsField,
  readFieldAnswers,
  readFields,
  startFieldValues,
};

export type {
  FieldAccess,
  FieldAnswer,
  FieldApplyResult,
  FieldCondition,
  FieldConditionTest,
  FieldElement,
  FieldKind,
  FieldManifestEntry,
  FieldOption,
  FieldPatch,
  FieldPluginOptions,
  FieldPreservationViolation,
  FieldProblem,
  FieldRead,
  FieldRefusal,
  FieldSettings,
  FieldShape,
  FieldSubmission,
  FieldTest,
  FieldValue,
};

const FIELD_TYPE = 'field';
const defaultFieldOptions: FieldPluginOptions = {};

function isTx(target: Editor | Transaction): target is Transaction {
  return 'step' in target && 'start' in target;
}

const isFieldElementNode = (
  node: NodeJSON | null | undefined,
  fieldType = FIELD_TYPE
): node is FieldElement =>
  Boolean(
    node &&
    isElementNode(node) &&
    node.type === fieldType &&
    typeof node.fieldId === 'string' &&
    isFieldKind(node.kind) &&
    typeof node.label === 'string' &&
    typeof node.role === 'string'
  );

function resolveFieldType(editor: Editor): string {
  return (
    pluginOptions<FieldPluginOptions>(editor, FIELD_TYPE)?.type ?? FIELD_TYPE
  );
}

function resolveFieldStore(
  editor: Editor
): StateStore<{ fillRole: string | null }> {
  return getPluginStore(editor, FIELD_TYPE) as unknown as StateStore<{
    fillRole: string | null;
  }>;
}

interface LocatedField {
  readonly key: NodeKey;
  readonly node: FieldElement;
  readonly pos: number;
  readonly root?: string;
}

function collectFields(
  target: Editor | Transaction,
  fieldType: string
): {
  readonly byId: Map<string, LocatedField>;
  readonly entries: LocatedField[];
  readonly lookup: (fieldId: string) => FieldElement | undefined;
  readonly nodes: FieldElement[];
} {
  const { doc } = target.state;
  const entries: LocatedField[] = [];
  const byId = new Map<string, LocatedField>();
  const nodes: FieldElement[] = [];

  const scanRoot = (root?: string) => {
    const size = doc.size(root);
    if (size <= 0) return;
    for (const [key, at, node] of doc.nodes(span(0, size, root))) {
      if (!isFieldElementNode(node, fieldType)) continue;
      const entry: LocatedField = {
        key,
        node,
        pos: at.pos,
        ...(root !== undefined ? { root } : {}),
      };
      entries.push(entry);
      nodes.push(node);
      if (!byId.has(node.fieldId)) byId.set(node.fieldId, entry);
    }
  };

  scanRoot(undefined);
  for (const name of doc.roots()) {
    if (name !== 'main') scanRoot(name);
  }

  return {
    byId,
    entries,
    lookup: (fieldId: string) => byId.get(fieldId)?.node,
    nodes,
  };
}

function buildFieldReads(target: Editor | Transaction, fieldType: string) {
  const editor = editorOf(target);
  const { byId, lookup, nodes } = collectFields(target, fieldType);
  const links = fieldLinks();
  const names = indexFieldNames(nodes);

  const toRead = (node: FieldElement): FieldRead => {
    const link =
      lookup(node.fieldId) === node
        ? links.link(node, lookup)
        : links.linkCopy(node, lookup);
    const problems = [
      ...fieldProblems(node, link),
      ...nameProblems(node, names, lookup),
    ];
    return {
      applies: link.applies,
      fieldId: node.fieldId,
      node,
      problems,
    };
  };

  const fields = (): readonly FieldRead[] => nodes.map(toRead);
  const field = (fieldId: string): FieldRead | null => {
    const entry = byId.get(fieldId);
    return entry ? toRead(entry.node) : null;
  };
  const evaluateCondition = (fieldId: string): boolean | null => {
    const r = field(fieldId);
    return r ? r.applies : null;
  };
  const targets = (fieldId: string): readonly string[] => {
    const entry = byId.get(fieldId);
    if (!entry) return [];
    return conditionTargets(entry.node.fieldId, nodes, lookup);
  };
  const isEditable = (fieldId: string): boolean => {
    if (editor.readOnly) return false;
    const entry = byId.get(fieldId);
    if (!entry) return false;
    const fillRole = hasPlugin(editor, FIELD_TYPE)
      ? (resolveFieldStore(editor).get('fillRole') ?? null)
      : null;
    if (fillRole !== null && entry.node.role !== fillRole) return false;
    if (hasPlugin(editor, 'lock') && isLocked(target, entry.key)) {
      return fillRole !== null && entry.node.role === fillRole;
    }
    return true;
  };
  const missingRequired = (role?: string): readonly FieldRead[] =>
    fields().filter(
      (item) =>
        (role === undefined || item.node.role === role) &&
        item.applies === true &&
        item.node.required === true &&
        !fillsField(item.node, item.node.value)
    );
  const values = (role?: string): Readonly<Record<string, FieldValue>> => {
    const out: Record<string, FieldValue> = {};
    for (const item of fields()) {
      if (role !== undefined && item.node.role !== role) continue;
      if (item.applies !== false && item.node.value !== undefined) {
        out[item.fieldId] = Array.isArray(item.node.value)
          ? [...item.node.value]
          : item.node.value;
      }
    }
    return out;
  };
  const submission = (role: string): FieldSubmission => {
    const out: Record<string, FieldValue> = {};
    for (const item of fields()) {
      if (item.node.role !== role) continue;
      if (item.node.value !== undefined) {
        out[item.fieldId] = Array.isArray(item.node.value)
          ? [...item.node.value]
          : item.node.value;
      }
    }
    return { role, values: out };
  };

  return {
    byId,
    conditionTargets: targets,
    evaluateCondition,
    field,
    fields,
    isFieldEditable: isEditable,
    missingRequired,
    submission,
    values,
  };
}

function applyFieldInsert(
  tx: Transaction,
  settings: FieldSettings,
  options: FieldInsertOptions | undefined,
  fieldType: string
): string {
  const problems = unfitSettings(settings);
  if (problems.length > 0) {
    throw new TypeError(`Field write refused: ${problems.join(', ')}.`);
  }
  const fieldId = nextFieldId();
  const fieldNode: ElementNode = {
    children: [],
    fieldId,
    kind: settings.kind,
    label: settings.label,
    role: settings.role,
    type: fieldType,
    ...(settings.condition !== undefined
      ? { condition: settings.condition }
      : {}),
    ...(settings.max !== undefined ? { max: settings.max } : {}),
    ...(settings.min !== undefined ? { min: settings.min } : {}),
    ...(settings.name !== undefined ? { name: settings.name } : {}),
    ...(settings.options !== undefined ? { options: settings.options } : {}),
    ...(settings.required !== undefined ? { required: settings.required } : {}),
    ...(settings.value !== undefined ? { value: settings.value } : {}),
    ...(settings.wordInstruction !== undefined
      ? { wordInstruction: settings.wordInstruction }
      : {}),
  };

  let at: Point;
  if (options?.at && typeof options.at === 'object' && 'pos' in options.at) {
    ({ at } = options);
  } else {
    const sel = rangeOf(selectionOf(tx));
    at = sel
      ? sel.focus
      : point(tx.state.doc.size(options?.root), options?.root);
  }
  replace(tx, at.pos, at.pos, at.root, [fieldNode]);
  if (options?.select) {
    select(tx, point(at.pos + 1, at.root));
  }
  return fieldId;
}

function applyFieldUpdate(
  editor: Editor,
  tx: Transaction,
  fieldId: string,
  patch: FieldPatch,
  fieldType: string
): boolean {
  if (editor.readOnly) return false;
  const { byId } = collectFields(tx, fieldType);
  const entry = byId.get(fieldId);
  if (!entry) return false;

  const merged: Record<string, unknown> = { ...entry.node };
  const propsPatch: Record<string, Json> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) {
      delete merged[k];
      propsPatch[k] = null;
    } else {
      merged[k] = v;
      propsPatch[k] = v;
    }
  }
  if ('kind' in patch && patch.kind !== entry.node.kind) {
    if (
      patch.kind !== 'choice' &&
      patch.kind !== 'multiple' &&
      'options' in merged
    ) {
      delete merged.options;
      propsPatch.options = null;
    }
    if (patch.kind !== 'multiple') {
      if ('min' in merged) {
        delete merged.min;
        propsPatch.min = null;
      }
      if ('max' in merged) {
        delete merged.max;
        propsPatch.max = null;
      }
    }
    if (
      !('value' in patch) &&
      merged.value !== undefined &&
      !fitsField(merged as unknown as FieldShape, merged.value)
    ) {
      delete merged.value;
      propsPatch.value = null;
    }
  }
  if (
    'value' in patch &&
    patch.value !== undefined &&
    !fitsField(merged as unknown as FieldShape, patch.value)
  ) {
    return false;
  }

  if ('condition' in patch && patch.condition !== undefined) {
    if (!isFieldCondition(patch.condition)) {
      throw new TypeError('Field write refused: invalid condition.');
    }
    const nextNode = merged as unknown as FieldElement;
    const oldRefs = new Set(conditionRefs(entry.node.condition));
    const addedRefs = new Set(
      conditionRefs(patch.condition).filter((ref) => !oldRefs.has(ref))
    );
    if (addedRefs.size > 0) {
      const graph = conditionGraph((id) =>
        id === fieldId ? nextNode : byId.get(id)?.node
      );
      if (graph.reaches(nextNode, fieldId, addedRefs)) {
        throw new TypeError('Field write refused: condition creates a cycle.');
      }
    }
  }

  setProps(tx, entry.key, propsPatch);

  // Mirror value across fields sharing the same (role, name).
  if ('value' in patch && entry.node.name) {
    for (const other of byId.values()) {
      if (
        other.key !== entry.key &&
        other.node.role === entry.node.role &&
        other.node.name === entry.node.name
      ) {
        const otherBlk = elementOf(tx, other.key);
        if (otherBlk) {
          setProps(tx, otherBlk.key, {
            value: patch.value === undefined ? null : patch.value,
          });
        }
      }
    }
  }

  return true;
}

type AuthoredReviewContribution = Readonly<{
  ledger: Readonly<{
    project: (
      lens: Readonly<{ ids?: readonly string[]; kind: 'base' | 'proposed' }>
    ) => Readonly<{ doc: Doc }>;
  }>;
}>;

function readAuthoredReview(editor: Editor): AuthoredReviewContribution | null {
  for (const contrib of facet(editor, contributionFacet)) {
    if (
      contrib.id === 'authored.changes' &&
      typeof contrib.value === 'function'
    ) {
      return (contrib.value as (ed: Editor) => AuthoredReviewContribution)(
        editor
      );
    }
  }
  return null;
}

function nodeAtPos(doc: Doc, pos: number, root?: string): NodeJSON | undefined {
  const size = doc.size(root);
  if (pos < 0 || pos >= size) return undefined;
  for (const [, at, node] of doc.nodes(
    span(pos, Math.min(size, pos + 1), root)
  )) {
    if (at.pos === pos) return node;
  }
  return undefined;
}

function collectFieldsInDoc(
  doc: Doc,
  fieldType: string
): Map<
  NodeKey,
  {
    readonly node: FieldElement;
    readonly pos: number;
    readonly root?: string;
  }
> {
  const out = new Map<
    NodeKey,
    {
      readonly node: FieldElement;
      readonly pos: number;
      readonly root?: string;
    }
  >();
  const scanRoot = (root?: string) => {
    const size = doc.size(root);
    if (size <= 0) return;
    for (const [key, at, node] of doc.nodes(span(0, size, root))) {
      if (isFieldElementNode(node, fieldType)) {
        out.set(key, {
          node,
          pos: at.pos,
          ...(root !== undefined ? { root } : {}),
        });
      }
    }
  };
  scanRoot(undefined);
  for (const name of doc.roots()) {
    if (name !== 'main') scanRoot(name);
  }
  return out;
}

function collectChildRootOwners(doc: Doc): Map<string, Set<NodeKey>> {
  const owners = new Map<string, Set<NodeKey>>();
  const scanRoot = (root?: string) => {
    const size = doc.size(root);
    if (size <= 0) return;
    for (const [key, , node] of doc.nodes(span(0, size, root))) {
      if (!isElementNode(node)) continue;
      const { childRoots } = node as Readonly<Record<string, unknown>>;
      if (
        typeof childRoots !== 'object' ||
        childRoots === null ||
        Array.isArray(childRoots)
      ) {
        continue;
      }
      for (const rootName of Object.values(
        childRoots as Record<string, unknown>
      )) {
        if (typeof rootName !== 'string' || !rootName) continue;
        let bucket = owners.get(rootName);
        if (!bucket) {
          bucket = new Set();
          owners.set(rootName, bucket);
        }
        bucket.add(key);
      }
    }
  };
  scanRoot(undefined);
  for (const name of doc.roots()) {
    if (name !== 'main') scanRoot(name);
  }
  return owners;
}

function findPendingDeletedNameGroups(
  baseDoc: Doc,
  targetDoc: Doc,
  fieldType: string
): Set<string> {
  const groups = new Set<string>();
  const baseFields = collectFieldsInDoc(baseDoc, fieldType);
  if (baseFields.size === 0) return groups;
  const childRootOwners = collectChildRootOwners(baseDoc);
  const deadRoots = new Set<string>();
  for (const [rootName, ownerKeys] of childRootOwners) {
    let anyAlive = false;
    for (const ownerKey of ownerKeys) {
      if (targetDoc.node(ownerKey)) {
        anyAlive = true;
        break;
      }
    }
    if (!anyAlive) deadRoots.add(rootName);
  }
  for (const [key, entry] of baseFields) {
    const deleted =
      !targetDoc.node(key) ||
      (entry.root !== undefined && deadRoots.has(entry.root));
    if (deleted && entry.node.name) {
      groups.add(JSON.stringify([entry.node.role, entry.node.name]));
    }
  }
  return groups;
}

function findPendingReviewFieldState(
  editor: Editor,
  fieldType: string
): ReadonlyMap<NodeKey, { readonly proposedValue?: FieldValue }> {
  const waiting = new Map<NodeKey, { readonly proposedValue?: FieldValue }>();
  if (!hasPlugin(editor, 'authored')) return waiting;
  const review = readAuthoredReview(editor);
  if (!review) return waiting;
  const baseDoc = review.ledger.project({ kind: 'base' }).doc;
  const proposedDoc = review.ledger.project({ kind: 'proposed' }).doc;
  const liveFields = collectFieldsInDoc(editor.doc, fieldType);
  if (liveFields.size === 0) return waiting;
  const baseFields = collectFieldsInDoc(baseDoc, fieldType);
  const proposedFields = collectFieldsInDoc(proposedDoc, fieldType);
  const baseById = new Map<string, FieldElement>();
  for (const entry of baseFields.values()) {
    if (!baseById.has(entry.node.fieldId)) {
      baseById.set(entry.node.fieldId, entry.node);
    }
  }
  const proposedById = new Map<string, FieldElement>();
  for (const entry of proposedFields.values()) {
    if (!proposedById.has(entry.node.fieldId)) {
      proposedById.set(entry.node.fieldId, entry.node);
    }
  }
  const childRootOwners = collectChildRootOwners(baseDoc);
  const deadRoots = new Set<string>();
  for (const [rootName, ownerKeys] of childRootOwners) {
    let anyAlive = false;
    for (const ownerKey of ownerKeys) {
      if (proposedDoc.node(ownerKey)) {
        anyAlive = true;
        break;
      }
    }
    if (!anyAlive) deadRoots.add(rootName);
  }
  for (const [key, entry] of liveFields) {
    const proposedNode =
      proposedFields.get(key)?.node ?? proposedById.get(entry.node.fieldId);
    if (
      !proposedNode ||
      (entry.root !== undefined && deadRoots.has(entry.root))
    ) {
      waiting.set(key, {});
      continue;
    }
    const baseNode =
      baseFields.get(key)?.node ?? baseById.get(entry.node.fieldId);
    if (!baseNode || !sameFieldValue(baseNode.value, proposedNode.value)) {
      waiting.set(
        key,
        proposedNode.value !== undefined
          ? { proposedValue: proposedNode.value }
          : {}
      );
    }
  }
  return waiting;
}

function checkFieldInvariants(
  start: EditorState,
  next: EditorState,
  change: Change,
  fieldType: string
): string | null {
  if (change.steps.every((s) => s.kind === 'selection')) return null;
  if (change.tags.includes('collaboration') || change.origin === 'remote') {
    return null;
  }
  const { editor } = hostOf(start);
  if (!editor) return null;

  for (const step of change.steps) {
    if (step.kind !== 'props') continue;
    if (
      Object.hasOwn(step.set, 'name') &&
      step.set.name !== null &&
      step.set.name !== undefined
    ) {
      const targetNode = nodeAtPos(start.doc, step.at.pos, step.at.root);
      if (
        isFieldElementNode(targetNode, fieldType) &&
        !isFieldName(step.set.name)
      ) {
        return 'invalid-field-name';
      }
    }
  }

  const fillRole = hasPlugin(editor, FIELD_TYPE)
    ? (resolveFieldStore(editor).get('fillRole') ?? null)
    : null;

  if (fillRole !== null) {
    if (change.origin === 'review') return 'fill-role-confined';
    const waitingKeys = findPendingReviewFieldState(editor, fieldType);
    const liveFields =
      waitingKeys.size > 0 ? collectFieldsInDoc(start.doc, fieldType) : null;
    for (const step of change.steps) {
      if (step.kind === 'selection') continue;
      if (step.kind !== 'props') return 'fill-role-confined';
      const targetNode = nodeAtPos(start.doc, step.at.pos, step.at.root);
      if (
        !isFieldElementNode(targetNode, fieldType) ||
        targetNode.role !== fillRole
      ) {
        return 'fill-role-confined';
      }
      const keys = [...Object.keys(step.set), ...step.unset];
      if (keys.length === 0 || keys.some((k) => k !== 'value')) {
        return 'fill-role-confined';
      }
      if (
        Object.hasOwn(step.set, 'value') &&
        step.set.value !== null &&
        step.set.value !== undefined &&
        !fitsField(targetNode, step.set.value)
      ) {
        return 'fill-role-confined';
      }
      if (waitingKeys.size > 0 && liveFields) {
        for (const [k, entry] of liveFields) {
          if (!waitingKeys.has(k)) continue;
          const isTarget =
            entry.pos === step.at.pos && entry.root === step.at.root;
          const isSameNameSibling =
            Boolean(targetNode.name) &&
            entry.node.role === targetNode.role &&
            entry.node.name === targetNode.name;
          if (isTarget || isSameNameSibling) {
            return 'field-waits-for-review';
          }
        }
      }
    }
  }

  if (
    hasPlugin(editor, 'authored') &&
    !change.effects.some((e) => e.key === 'decide')
  ) {
    const startFields = collectFieldsInDoc(start.doc, fieldType);
    const nextFields = collectFieldsInDoc(next.doc, fieldType);
    const touchedGroups = new Set<string>();
    for (const [key, curr] of nextFields) {
      const prev = startFields.get(key);
      const valueChanged = !sameFieldValue(prev?.node.value, curr.node.value);
      if (!valueChanged) continue;
      if (curr.node.name) {
        touchedGroups.add(JSON.stringify([curr.node.role, curr.node.name]));
      }
      if (prev?.node.name) {
        touchedGroups.add(JSON.stringify([prev.node.role, prev.node.name]));
      }
    }
    const sameTxDeletedGroups = new Set<string>();
    if (change.origin === 'review' && change.steps.length > 0) {
      const tracked = [...startFields.values()]
        .filter((f) => Boolean(f.node.name))
        .map((f) => ({
          deleted: false,
          group: JSON.stringify([f.node.role, f.node.name]),
          pos: f.pos,
          root: f.root,
        }));
      for (const step of change.steps) {
        if (step.kind === 'replace') {
          const rFrom = Math.min(step.range.anchor.pos, step.range.focus.pos);
          const rTo = Math.max(step.range.anchor.pos, step.range.focus.pos);
          const rRoot = selectionRoot(step.range);
          const insWidth =
            widthOfAll(start, step.insert.value.children) -
            step.insert.openStart -
            step.insert.openEnd;
          const delta = insWidth - (rTo - rFrom);
          for (const item of tracked) {
            if (item.deleted || item.root !== rRoot) continue;
            if (item.pos >= rFrom && item.pos < rTo) {
              item.deleted = true;
              sameTxDeletedGroups.add(item.group);
            } else if (item.pos >= rTo) {
              item.pos += delta;
            }
          }
        } else if (
          step.kind === 'props' &&
          (Object.hasOwn(step.set, 'value') || step.unset.includes('value'))
        ) {
          const hit = tracked.find(
            (item) =>
              !item.deleted &&
              item.root === step.at.root &&
              item.pos === step.at.pos
          );
          if (hit) touchedGroups.add(hit.group);
        }
      }
    }
    if (touchedGroups.size > 0) {
      const review = readAuthoredReview(editor);
      if (review) {
        const proposedDoc = review.ledger.project({ kind: 'proposed' }).doc;
        const pendingGroups = findPendingDeletedNameGroups(
          editor.doc,
          proposedDoc,
          fieldType
        );
        for (const group of touchedGroups) {
          if (pendingGroups.has(group)) {
            return 'field-pending-delete-sibling';
          }
        }
      }
      for (const group of touchedGroups) {
        if (sameTxDeletedGroups.has(group)) {
          return 'field-pending-delete-sibling';
        }
      }
      if (change.origin === 'review') {
        const sameTxGroups = findPendingDeletedNameGroups(
          start.doc,
          next.doc,
          fieldType
        );
        for (const group of touchedGroups) {
          if (sameTxGroups.has(group)) {
            return 'field-pending-delete-sibling';
          }
        }
      }
    }
  }

  return null;
}

/** Placement options for inserting a field element via `fieldInsert`. */
export type FieldInsertOptions = Readonly<{
  at?: Point;
  root?: string;
  select?: boolean;
}>;

/** Headless plugin providing inline form field elements, validation, and role-based fill mode. */
export const FieldPlugin = definePlugin<FieldPluginOptions>({
  build: ({ options }) => {
    const fieldType = options.type ?? FIELD_TYPE;
    return [
      ...nodeSchema(
        {
          group: 'inline',
          inline: true,
          properties: {
            condition: { kind: 'json' },
            description: { kind: 'string' },
            fieldId: { kind: 'string' },
            kind: { kind: 'string' },
            label: { kind: 'string' },
            max: { kind: 'number' },
            min: { kind: 'number' },
            name: { kind: 'string' },
            options: { kind: 'json' },
            placeholder: { kind: 'string' },
            required: { kind: 'boolean' },
            role: { kind: 'string' },
            value: { kind: 'json' },
            wordInstruction: { kind: 'string' },
          },
          selectable: false,
          type: fieldType,
          void: true,
        },
        FIELD_TYPE
      ),
      provide(pluginStoreFacet, {
        initialState: () => ({
          fillRole: options.initialState?.fillRole ?? null,
        }),
        key: FIELD_TYPE,
      }),
      provide(lifecycleFacet, {
        key: FIELD_TYPE,
        mount: ({ editor }) =>
          registerFieldAccessReader(editor, (reader, fieldId) => {
            const reads = buildFieldReads(reader, fieldType);
            const found = reads.field(fieldId);
            const entry = reads.byId.get(fieldId);
            if (!found || !entry) return null;
            const locked =
              hasPlugin(reader, 'lock') && isLocked(reader, entry.key);
            const pendingState = findPendingReviewFieldState(
              editorOf(reader),
              fieldType
            ).get(entry.key);
            const waitsForReview = pendingState !== undefined;
            const node =
              pendingState?.proposedValue !== undefined
                ? { ...found.node, value: pendingState.proposedValue }
                : found.node;
            return {
              ...found,
              locked,
              node,
              waitsForReview,
            };
          }),
      }),
      lockWriteExemption({
        id: 'field-value',
        properties: ['value'],
      }),
      provide(invariantFacet, {
        check: (start: EditorState, next: EditorState, change: Change) =>
          checkFieldInvariants(start, next, change, fieldType),
      }),
      provide(transferFacet, {
        onPaste: (slice, state) => {
          const existingIds = collectDocFieldIds(state.doc, fieldType);
          const nextValue = remapCollidingFieldDocument(
            slice.value,
            existingIds,
            fieldType
          );
          return nextValue === slice.value
            ? slice
            : { ...slice, value: nextValue };
        },
        pluginKey: FIELD_TYPE,
      }),
      override(InsertSlice, ({ input, next, tx }) => {
        const existingIds = collectDocFieldIds(tx.state.doc, fieldType);
        const nextValue = remapCollidingFieldDocument(
          input.value,
          existingIds,
          fieldType
        );
        return next(
          nextValue === input.value ? input : { ...input, value: nextValue }
        );
      }),
      provide(domElementSpecFacet, {
        renderer: (el) =>
          draw({
            attrs: {
              'data-field-id': typeof el.fieldId === 'string' ? el.fieldId : '',
              'data-field-kind': typeof el.kind === 'string' ? el.kind : 'text',
              'data-field-name': typeof el.name === 'string' ? el.name : '',
            },
            children: [],
            tag: 'span',
          }),
        type: fieldType,
      }),
      ...buildFieldCodecFacets(fieldType, options),
    ];
  },
  key: FIELD_TYPE,
  options: defaultFieldOptions,
});

/** Returns the field IDs that `fieldId` can safely target in its visibility condition without creating a cycle. */
export const fieldConditionTargets = (
  target: Editor | Transaction,
  fieldId: string
): readonly string[] =>
  buildFieldReads(target, resolveFieldType(editorOf(target))).conditionTargets(
    fieldId
  );

/** Evaluates whether `fieldId`'s visibility condition applies, or `null` if the field does not exist. */
export const fieldEvaluateCondition = (
  target: Editor | Transaction,
  fieldId: string
): boolean | null =>
  buildFieldReads(target, resolveFieldType(editorOf(target))).evaluateCondition(
    fieldId
  );

/** Reads the field node, validation problems, and condition status for `fieldId`, or `null` if missing. */
export const fieldRead = (
  target: Editor | Transaction,
  fieldId: string
): FieldRead | null => {
  if (!isTx(target)) {
    const accessed = readFieldWithAccess(target, fieldId);
    if (accessed) return accessed;
  }
  return buildFieldReads(target, resolveFieldType(editorOf(target))).field(
    fieldId
  );
};

/** Lists all fields in document order with their validation problems and condition status. */
export const fieldList = (target: Editor | Transaction): readonly FieldRead[] =>
  buildFieldReads(target, resolveFieldType(editorOf(target))).fields();

/** Returns whether `fieldId` can be edited under the current read-only, fill-role, and lock state. */
export const isFieldEditable = (
  target: Editor | Transaction,
  fieldId: string
): boolean =>
  buildFieldReads(target, resolveFieldType(editorOf(target))).isFieldEditable(
    fieldId
  );

/** Lists required applicable fields that do not yet have a filled value, optionally filtered by `role`. */
export const fieldMissingRequired = (
  target: Editor | Transaction,
  role?: string
): readonly FieldRead[] =>
  buildFieldReads(target, resolveFieldType(editorOf(target))).missingRequired(
    role
  );

/** Collects a `FieldSubmission` payload of filled field values owned by `role` from `target`. */
export const fieldGetSubmission = (
  target: Editor | Transaction,
  role: string
): FieldSubmission =>
  buildFieldReads(target, resolveFieldType(editorOf(target))).submission(role);

/** Collects a map of field IDs to filled values from `target`, optionally filtered by `role`. */
export const fieldValues = (
  target: Editor | Transaction,
  role?: string
): Readonly<Record<string, FieldValue>> =>
  buildFieldReads(target, resolveFieldType(editorOf(target))).values(role);

/** Clears the value of `fieldId` on `target` (editor or active transaction). */
export const fieldClearValue = (
  target: Editor | Transaction,
  fieldId: string
): boolean => fieldSet(target, fieldId, { value: undefined });

/** Inserts a new field element with `settings` into `target` and returns its generated `fieldId`. */
export function fieldInsert(
  tx: Transaction,
  settings: FieldSettings,
  options?: FieldInsertOptions
): string;
export function fieldInsert(
  editor: Editor,
  settings: FieldSettings,
  options?: FieldInsertOptions
): string | null;
export function fieldInsert(
  target: Editor | Transaction,
  settings: FieldSettings,
  options?: FieldInsertOptions
): string | null {
  const editor = editorOf(target);
  const type = resolveFieldType(editor);
  if (isTx(target)) return applyFieldInsert(target, settings, options, type);
  const res = editor.updateResult((tx) =>
    applyFieldInsert(tx, settings, options, type)
  );
  return res.status !== 'refused' ? res.value : null;
}

/** Patches settings or value properties of `fieldId` on `target` (editor or active transaction). */
export const fieldSet = (
  target: Editor | Transaction,
  fieldId: string,
  patch: FieldPatch
): boolean => {
  const editor = editorOf(target);
  const type = resolveFieldType(editor);
  if (isTx(target)) {
    return applyFieldUpdate(editor, target, fieldId, patch, type);
  }
  const res = editor.updateResult((tx) =>
    applyFieldUpdate(editor, tx, fieldId, patch, type)
  );
  return res.status !== 'refused' && res.value;
};

/** Sets the answer `value` of `fieldId` on `target` (editor or active transaction). */
export const fieldSetValue = (
  target: Editor | Transaction,
  fieldId: string,
  value: FieldValue | undefined
): boolean => fieldSet(target, fieldId, { value });

/** Updates settings or value properties of `fieldId` on `target` (alias of `fieldSet`). */
export const fieldUpdate = (
  target: Editor | Transaction,
  fieldId: string,
  patch: FieldPatch
): boolean => fieldSet(target, fieldId, patch);
