import {
  applyStep,
  AuthoredPolicyPort,
  type AuthoredPolicyPortApi,
  capabilityFacet,
  type CapabilitySlot,
  type CodecEntry,
  createPortToken,
  definePlugin,
  type Descendant,
  type DocumentValue,
  docxRule,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  getPluginStore,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  htmlRule,
  isElementNode,
  isTextNode,
  lifecycleFacet,
  LockPolicyPort,
  mapPath,
  markdownRule,
  nodesInsert,
  nodesSet,
  override,
  type Path,
  plainTextRule,
  pluginOptions,
  pluginStoreFacet,
  provide,
  renderStaticFacet,
  ReplaceSlice,
  schemaContribution,
  type StateStore,
  type Step,
  type Transaction,
  uniqueHolder,
  valueGet,
} from '../../core';
import { isEditorDryRun } from '../../core/editor';
import { requireParsedIds } from '../../core/element-ids';
import { escapeHtmlAttr, escapeHtmlText } from '../../core/render-values';
import { EditorSchemaValidationError } from '../../core/schema';
import { getTxScope } from '../../core/scope-coords';
import {
  isTrustedEditorInit,
  isTrustedRemoteActive,
} from '../../core/trusted-remote';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';
import { lockWriteExemption } from '../lock';
import {
  applyFieldValues,
  fieldSubmission,
  readFieldAnswers,
  readFields,
  startFieldValues,
} from './applyFieldValues';
import {
  registerFieldAccessReader,
  reuseFieldNames,
  sharedFieldLinksForDoc,
  sharedFieldNamesForDoc,
} from './fieldCache.internal';
import { assertPreservedFieldIds, extractFieldManifest } from './fieldManifest';
import {
  conditionGraph,
  conditionProblem,
  conditionRefs,
  conditionTargets,
  conditionTestKey,
  conditionTests,
  FIELD_KINDS,
  FIELD_TESTS,
  fieldLinks,
  fieldProblems,
  fillsField,
  fitsField,
  indexFieldNames,
  isAuthoredFormatOnlyPropertyWrite,
  isFieldCondition,
  isFieldKind,
  isFieldName,
  isFieldOptions,
  isFieldValue,
  isMaxCount,
  isMinCount,
  nameProblems,
  remapFieldCondition,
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
const UNKNOWN_FILL_MODE = Symbol('unknown fill mode');

const NANOID_ALPHABET =
  'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';

const fieldNanoid = (size = 21): string => {
  const bytes = new Uint8Array(size);
  const cryptoObj = (
    globalThis as {
      readonly crypto?: {
        readonly getRandomValues?: (a: Uint8Array) => Uint8Array;
      };
    }
  ).crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < size; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let id = '';
  for (let i = 0; i < size; i += 1) {
    id += NANOID_ALPHABET[bytes[i] & 63];
  }
  return id;
};

// An attempted fill must reach admission even if it produced no document steps.
const refusedFill = Symbol('field-fill:refused');

const refusal = (reason: string) =>
  new TypeError(`Field write refused: ${reason}.`);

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

const serializeFieldHtmlAttributes = (
  node: FieldElement
): Readonly<Record<string, string | undefined>> => {
  const json = (value: unknown) =>
    value === undefined ? undefined : JSON.stringify(value);

  return {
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
  };
};

const serializeFieldHtml = (node: FieldElement): string => {
  const attrs = serializeFieldHtmlAttributes(node);
  let attrStr = '';
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) continue;
    attrStr += ` ${k}="${escapeHtmlAttr(v)}"`;
  }
  return `<span${attrStr}>${escapeHtmlText(fieldText({ node }))}</span>`;
};

const isFieldElementNode = (
  node: Descendant | null | undefined,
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

interface LocatedField {
  readonly node: FieldElement;
  readonly path: Path;
  readonly root?: string;
}

interface DocumentFieldIndex {
  readonly links?: ReturnType<typeof fieldLinks>;
  readonly byId: ReadonlyMap<string, LocatedField>;
  readonly entries: readonly LocatedField[];
  readonly lookup: (fieldId: string) => FieldElement | undefined;
  readonly nodes: readonly FieldElement[];
}

function collectLocatedFields(
  doc: DocumentValue,
  fieldType = FIELD_TYPE,
  original?: DocumentValue
): DocumentFieldIndex {
  let existing: DocumentFieldIndex | undefined;
  const malformed = new Set<string>();
  const entries: LocatedField[] = [];
  const byId = new Map<string, LocatedField>();
  const nodes: FieldElement[] = [];
  const roots = new Set<string>();

  const walk = (
    list: readonly Descendant[],
    prefix: Path,
    root: string | undefined
  ): void => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (!isElementNode(node)) continue;
      const path = [...prefix, i];
      if (node.childRoots && typeof node.childRoots === 'object') {
        for (const name of Object.values(node.childRoots)) {
          if (typeof name === 'string') roots.add(name);
        }
      }
      if (
        original &&
        node.type === fieldType &&
        typeof node.fieldId === 'string' &&
        !isFieldElementNode(node, fieldType)
      ) {
        malformed.add(node.fieldId);
      }
      if (isFieldElementNode(node, fieldType)) {
        const entry: LocatedField =
          root === undefined ? { node, path } : { node, path, root };
        entries.push(entry);
        nodes.push(node);
        if (!byId.has(node.fieldId)) byId.set(node.fieldId, entry);
        else if (original) {
          existing ??= collectLocatedFields(original, fieldType);
          const holder = existing.lookup(node.fieldId);
          if (holder === node || (holder?.id && holder.id === node.id)) {
            byId.set(node.fieldId, entry);
          }
        }
      }
      if (
        node.children.length > 0 &&
        !(node.children.length === 1 && !isElementNode(node.children[0]))
      ) {
        walk(node.children, path, root);
      }
    }
  };

  walk(doc.children, [], undefined);
  if (doc.roots) {
    for (const name of Object.keys(doc.roots)) roots.add(name);
    for (const name of roots) {
      if (!Object.hasOwn(doc.roots, name)) continue;
      const rootNodes = doc.roots[name];
      if (Array.isArray(rootNodes)) walk(rootNodes, [], name);
    }
  }

  return {
    byId,
    entries,
    links: original ? fieldLinks() : undefined,
    lookup: (fieldId: string) => {
      if (malformed.has(fieldId)) {
        throw refusal(`malformed field ${JSON.stringify(fieldId)}`);
      }
      return byId.get(fieldId)?.node;
    },
    nodes,
  };
}

function collectRawFieldElements(
  nodes: readonly Descendant[],
  fieldType = FIELD_TYPE,
  out: ElementNode[] = []
): ElementNode[] {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (node.type === fieldType) out.push(node);
    if (
      node.children.length > 0 &&
      !(node.children.length === 1 && !isElementNode(node.children[0]))
    ) {
      collectRawFieldElements(node.children, fieldType, out);
    }
  }
  return out;
}

function collectDocFieldNodes(
  doc: DocumentValue,
  fieldType = FIELD_TYPE
): ElementNode[] {
  const out: ElementNode[] = [];
  collectRawFieldElements(doc.children, fieldType, out);
  if (doc.roots) {
    for (const rootNodes of Object.values(doc.roots)) {
      if (Array.isArray(rootNodes)) {
        collectRawFieldElements(rootNodes, fieldType, out);
      }
    }
  }
  return out;
}

const EMPTY_FIELD_READS: readonly FieldRead[] = Object.freeze([]);
const fieldReadsCache = new WeakMap<
  DocumentValue,
  Map<string, readonly FieldRead[]>
>();

function readFieldReadsFromDoc(
  doc: DocumentValue,
  fieldType = FIELD_TYPE,
  draft?: DocumentFieldIndex
): readonly FieldRead[] {
  let byType = fieldReadsCache.get(doc);
  const cached = byType?.get(fieldType);
  if (cached) return cached;

  const { lookup, nodes } = draft ?? collectLocatedFields(doc, fieldType);
  let result: readonly FieldRead[];
  if (nodes.length === 0) {
    result = EMPTY_FIELD_READS;
  } else {
    const links = draft?.links ?? sharedFieldLinksForDoc(doc);
    const hasNamed = nodes.some(({ name }) => name !== undefined);
    const index = hasNamed
      ? sharedFieldNamesForDoc(doc, () => nodes)
      : undefined;

    result = Object.freeze(
      nodes.map((node) => {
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
      })
    );
  }

  if (!byType) {
    byType = new Map();
    fieldReadsCache.set(doc, byType);
  }
  byType.set(fieldType, result);
  return result;
}

function locateFieldById(
  editor: Editor,
  fieldId: string,
  fieldType = FIELD_TYPE
): LocatedField | null {
  const holder = uniqueHolder(editor, 'fieldId', fieldId);
  if (!holder) return null;
  const root = holder.root === 'main' ? undefined : holder.root;
  const node = getNodeAtDoc(valueGet(editor), holder.path, root);
  if (!isFieldElementNode(node, fieldType)) return null;
  return root === undefined
    ? { node, path: holder.path }
    : { node, path: holder.path, root };
}

function readSingleField(
  editor: Editor,
  fieldId: string,
  fieldType = FIELD_TYPE,
  draft?: { doc: DocumentValue; index: DocumentFieldIndex }
): { readonly located: LocatedField; readonly read: FieldRead } | null {
  const located = draft
    ? draft.index.byId.get(fieldId)
    : locateFieldById(editor, fieldId, fieldType);
  if (!located) return null;

  const doc = draft?.doc ?? valueGet(editor);
  const { node } = located;
  const held =
    draft?.index.lookup ??
    ((id: string) => locateFieldById(editor, id, fieldType)?.node);
  const links = draft?.index.links ?? sharedFieldLinksForDoc(doc);
  const link = links.link(node, held);
  const problems = [
    ...fieldProblems(node, link),
    ...(node.name === undefined
      ? []
      : nameProblems(
          node,
          sharedFieldNamesForDoc(
            doc,
            () => collectLocatedFields(doc, fieldType).nodes
          ),
          held
        )),
  ];

  return {
    located,
    read: {
      applies: link.applies,
      fieldId,
      node,
      problems,
    },
  };
}

type AuthoredPortExtended = AuthoredPolicyPortApi & {
  readonly reviewOf?: (node: unknown) => {
    readonly marks?: ReadonlyArray<{
      readonly key?: string;
      readonly kind?: string;
    }>;
  };
};

const pendingDeleteCache = new WeakMap<DocumentValue, ReadonlySet<string>>();

function collectDeletedOwnedRoots(
  doc: DocumentValue,
  authored: AuthoredPortExtended
): ReadonlySet<string> {
  const deletedRoots = new Set<string>();
  const isPendingDeleted = (node: ElementNode): boolean =>
    Boolean(authored.reviewOf?.(node)?.marks?.some((m) => m.kind === 'delete'));

  const enqueueOwnedRoots = (node: ElementNode) => {
    const rawChildRoots = (node as Readonly<Record<string, unknown>>)
      .childRoots;
    if (
      !rawChildRoots ||
      typeof rawChildRoots !== 'object' ||
      Array.isArray(rawChildRoots)
    ) {
      return;
    }
    for (const rootKey of Object.values(
      rawChildRoots as Readonly<Record<string, unknown>>
    )) {
      if (typeof rootKey === 'string' && !deletedRoots.has(rootKey)) {
        deletedRoots.add(rootKey);
        const childNodes =
          doc.roots && Object.hasOwn(doc.roots, rootKey)
            ? doc.roots[rootKey]
            : undefined;
        if (Array.isArray(childNodes)) {
          walkForOwnedRoots(childNodes, true);
        }
      }
    }
  };

  const walkForOwnedRoots = (
    nodes: readonly Descendant[],
    ancestorDeleted: boolean
  ) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const deletedHere = ancestorDeleted || isPendingDeleted(node);
      if (deletedHere) {
        enqueueOwnedRoots(node);
      }
      if (node.children.length > 0) {
        walkForOwnedRoots(node.children, deletedHere);
      }
    }
  };

  walkForOwnedRoots(doc.children, false);
  if (doc.roots) {
    for (const [rootKey, rootNodes] of Object.entries(doc.roots)) {
      if (Array.isArray(rootNodes)) {
        walkForOwnedRoots(rootNodes, deletedRoots.has(rootKey));
      }
    }
  }
  return deletedRoots;
}

function getPendingDeletedFieldIds(
  doc: DocumentValue,
  authored: AuthoredPortExtended,
  fieldType = FIELD_TYPE
): ReadonlySet<string> {
  const cached = pendingDeleteCache.get(doc);
  if (cached) return cached;

  const deleted = new Set<string>();
  const stored = collectLocatedFields(doc, fieldType).byId;
  if (stored.size > 0) {
    let surviving: ReadonlyMap<string, LocatedField> | null = null;
    try {
      const projected = authored.project(doc, 'proposed');
      if (projected && projected !== doc) {
        surviving = collectLocatedFields(projected, fieldType).byId;
      }
    } catch {
      surviving = null;
    }
    const deletedOwnedRoots = collectDeletedOwnedRoots(doc, authored);

    for (const [fieldId, { node, root }] of stored) {
      if (
        (root !== undefined && deletedOwnedRoots.has(root)) ||
        (surviving && !surviving.has(fieldId)) ||
        authored.reviewOf?.(node)?.marks?.some((m) => m.kind === 'delete')
      ) {
        deleted.add(fieldId);
      }
    }
  }

  pendingDeleteCache.set(doc, deleted);
  return deleted;
}

function isAuthoredDecisionValueStep(
  step: Extract<Step, { readonly kind: 'setProps' }>
): boolean {
  const prevAuthored = (
    step.prev as Readonly<Record<string, unknown>> | undefined
  )?.authored;
  const nextAuthored = (
    step.next as Readonly<Record<string, unknown>> | undefined
  )?.authored;
  const prevLen = Array.isArray(prevAuthored) ? prevAuthored.length : 0;
  const nextLen = Array.isArray(nextAuthored) ? nextAuthored.length : 0;
  return prevLen > 0 && nextLen < prevLen;
}

function hasPendingDeleteValueWrite(
  before: DocumentValue,
  after: DocumentValue,
  steps: readonly Step[],
  authored: AuthoredPortExtended,
  fieldType = FIELD_TYPE
): boolean {
  const deletedAfter = getPendingDeletedFieldIds(after, authored, fieldType);
  if (deletedAfter.size === 0) return false;

  const prevFields = collectLocatedFields(before, fieldType).byId;
  const nextIndex = collectLocatedFields(after, fieldType);
  let afterNameIndex: ReturnType<typeof indexFieldNames> | undefined;

  const touchesDeletedFieldOrSibling = (
    fieldId: string,
    nextNode: FieldElement,
    prevNode: FieldElement | undefined
  ): boolean => {
    if (deletedAfter.has(fieldId)) return true;
    if (nextNode.name === undefined) return false;
    afterNameIndex ??= indexFieldNames(nextIndex.nodes);
    if (
      nameProblems(nextNode, afterNameIndex, nextIndex.lookup).includes(
        'name-conflict'
      )
    ) {
      return false;
    }
    for (const siblingId of afterNameIndex.byRole
      .get(nextNode.role)
      ?.get(nextNode.name) ?? []) {
      if (
        deletedAfter.has(siblingId) &&
        (prevNode !== undefined ||
          !sameFieldValue(
            nextNode.value,
            nextIndex.byId.get(siblingId)?.node.value
          ))
      ) {
        return true;
      }
    }
    return false;
  };

  let curDoc: DocumentValue = before;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.kind === 'setProps') {
      const targetNode = getNodeAtDoc(curDoc, step.path, step.root);
      if (
        isFieldElementNode(targetNode, fieldType) &&
        !isAuthoredDecisionValueStep(step)
      ) {
        const nextRec = step.next;
        const prevRec = step.prev as
          | Readonly<Record<string, unknown>>
          | undefined;
        const wroteValue =
          Object.hasOwn(nextRec, 'value') ||
          Boolean(prevRec && Object.hasOwn(prevRec, 'value'));
        if (wroteValue) {
          const finalNode = nextIndex.byId.get(targetNode.fieldId)?.node;
          if (
            finalNode &&
            touchesDeletedFieldOrSibling(
              targetNode.fieldId,
              finalNode,
              prevFields.get(targetNode.fieldId)?.node
            )
          ) {
            return true;
          }
        }
      }
    }
    if (i + 1 < steps.length) {
      curDoc = applyStep(curDoc, step);
    }
  }

  // Also check newly inserted fields whose value diverges from a pending-deleted named sibling.
  for (const [fieldId, { node: nextNode }] of nextIndex.byId) {
    if (prevFields.has(fieldId)) continue;
    if (nextNode.value === undefined) continue;
    if (touchesDeletedFieldOrSibling(fieldId, nextNode, undefined)) {
      return true;
    }
  }

  return false;
}

interface FieldInternalPortApi {
  readonly bindRoleStore: (
    store: StateStore<{ fillRole: string | null }>
  ) => () => void;
  readonly getFieldType: () => string;
  readonly getFillRole: () => string | null;
  readonly getStore: () => StateStore<{ fillRole: string | null }> | null;
}

const FIELD_INTERNAL_PORT =
  /*#__PURE__*/
  createPortToken<FieldInternalPortApi>('field.internal');

const replaceSliceRangesByDraft = new WeakMap<
  object,
  Array<readonly [number, number]>
>();

/** Unique capability symbol identifying the form field enforcement slot. */
export const FIELD_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.field');

interface FieldCapabilityState {
  activeTxDepth: number;
  lastCommittedRole: string | null | typeof UNKNOWN_FILL_MODE;
  startRole: string | null;
  switchedMidTx: boolean;
}

function isFieldValueOnlySetPropsStep(
  step: Extract<Step, { readonly kind: 'setProps' }>,
  curDoc: DocumentValue,
  role: string,
  fieldType: string
): boolean {
  const node = getNodeAtDoc(curDoc, step.path, step.root);
  if (!isFieldElementNode(node, fieldType)) return false;
  if (node.role !== role) return false;

  const allKeys = new Set<string>([
    ...Object.keys(step.prev),
    ...Object.keys(step.next),
  ]);
  for (const key of allKeys) {
    if (key === 'value') continue;
    const prevVal = Object.hasOwn(step.prev, key) ? step.prev[key] : undefined;
    const nextVal = Object.hasOwn(step.next, key) ? step.next[key] : undefined;
    if (!Object.is(prevVal, nextVal)) return false;
  }

  if (
    Object.hasOwn(step.next, 'value') &&
    step.next.value !== undefined &&
    !fitsField(node, step.next.value)
  ) {
    return false;
  }

  return true;
}

function remapPastedFieldIdsInTx(
  tx: Transaction,
  existingFieldNodes: WeakSet<ElementNode>,
  fieldType: string,
  replaceSliceRanges: ReadonlyArray<readonly [number, number]>
): void {
  const { steps } = tx;
  const isStepFromReplaceSlice = (stepIndex: number): boolean =>
    replaceSliceRanges.some(
      ([start, end]) => stepIndex >= start && stepIndex < end
    );
  const spliceStepEntries: Array<{
    readonly fromReplaceSlice: boolean;
    readonly relPaths: Path[];
    readonly root?: string;
    readonly stepIndex: number;
  }> = [];

  const collectFieldRelativePaths = (
    list: readonly Descendant[],
    prefix: Path,
    out: Path[]
  ): void => {
    for (let i = 0; i < list.length; i += 1) {
      const n = list[i];
      if (!isElementNode(n)) continue;
      const p = [...prefix, i];
      if (n.type === fieldType) {
        out.push(p);
      }
      if (
        n.children.length > 0 &&
        !(n.children.length === 1 && !isElementNode(n.children[0]))
      ) {
        collectFieldRelativePaths(n.children, p, out);
      }
    }
  };

  for (let sIdx = 0; sIdx < steps.length; sIdx += 1) {
    const step = steps[sIdx];
    if (step.kind === 'spliceChildren' && step.insert.length > 0) {
      const relPaths: Path[] = [];
      for (let k = 0; k < step.insert.length; k += 1) {
        const inserted = step.insert[k];
        if (!isElementNode(inserted)) continue;
        const basePath = [...step.path, step.index + k];
        if (inserted.type === fieldType) {
          relPaths.push(basePath);
        }
        if (
          inserted.children.length > 0 &&
          !(
            inserted.children.length === 1 &&
            !isElementNode(inserted.children[0])
          )
        ) {
          collectFieldRelativePaths(inserted.children, basePath, relPaths);
        }
      }
      if (relPaths.length > 0) {
        spliceStepEntries.push({
          fromReplaceSlice: isStepFromReplaceSlice(sIdx),
          relPaths,
          ...(step.root !== undefined ? { root: step.root } : {}),
          stepIndex: sIdx,
        });
      }
    }
  }
  if (spliceStepEntries.length === 0) return;

  const doc = tx.getValue();
  type WalkedField = {
    readonly node: ElementNode;
    readonly path: Path;
    readonly root?: string;
  };
  const allLocated: WalkedField[] = [];

  const walkAll = (
    list: readonly Descendant[],
    prefix: Path,
    root: string | undefined
  ): void => {
    for (let i = 0; i < list.length; i += 1) {
      const n = list[i];
      if (!isElementNode(n)) continue;
      const p = [...prefix, i];
      if (n.type === fieldType) {
        allLocated.push(
          root === undefined ? { node: n, path: p } : { node: n, path: p, root }
        );
      }
      if (
        n.children.length > 0 &&
        !(n.children.length === 1 && !isElementNode(n.children[0]))
      ) {
        walkAll(n.children, p, root);
      }
    }
  };
  walkAll(doc.children, [], undefined);
  if (doc.roots) {
    for (const [rKey, rNodes] of Object.entries(doc.roots)) {
      if (Array.isArray(rNodes)) walkAll(rNodes, [], rKey);
    }
  }

  const makePathKey = (path: Path, root?: string): string =>
    `${root ?? ''}:${path.join(',')}`;

  const claimedIds = new Set<string>();
  const locatedByPathKey = new Map<string, WalkedField>();
  const unclaimedNew: WalkedField[] = [];

  for (const loc of allLocated) {
    locatedByPathKey.set(makePathKey(loc.path, loc.root), loc);
    if (existingFieldNodes.has(loc.node)) {
      const rawId = (loc.node as { readonly fieldId?: unknown }).fieldId;
      if (typeof rawId === 'string' && rawId.length > 0) {
        claimedIds.add(rawId);
      }
    } else {
      unclaimedNew.push(loc);
    }
  }

  if (unclaimedNew.length === 0) return;

  // Map each spliceChildren step's inserted field paths forward through later steps
  // so multi-cell grid pastes keep each cell's inserted fields grouped per step.
  const processed = new Set<ElementNode>();
  const forceRemapNodes = new Set<ElementNode>();
  const stepGroups: WalkedField[][] = [];

  for (const entry of spliceStepEntries) {
    const group: WalkedField[] = [];
    for (const initialPath of entry.relPaths) {
      let mapped: Path | null = initialPath;
      for (let j = entry.stepIndex + 1; j < steps.length && mapped; j += 1) {
        mapped = mapPath(mapped, steps[j], entry.root);
      }
      if (!mapped) continue;
      const loc = locatedByPathKey.get(makePathKey(mapped, entry.root));
      if (!loc || existingFieldNodes.has(loc.node) || processed.has(loc.node)) {
        continue;
      }
      processed.add(loc.node);
      if (entry.fromReplaceSlice) forceRemapNodes.add(loc.node);
      group.push(loc);
    }
    if (group.length > 0) stepGroups.push(group);
  }

  const leftover = unclaimedNew.filter((loc) => !processed.has(loc.node));
  if (leftover.length > 0) stepGroups.push(leftover);

  // Merge consecutive step groups into one remap batch unless the next group
  // repeats a raw fieldId already seen in the current batch (e.g. table grid fill).
  const batches: WalkedField[][] = [];
  let currentBatch: WalkedField[] = [];
  let currentRawIds = new Set<string>();

  for (const group of stepGroups) {
    const groupRawIds: string[] = [];
    let repeatsRawId = false;
    for (const { node } of group) {
      const rawId = (node as { readonly fieldId?: unknown }).fieldId;
      if (typeof rawId === 'string' && rawId.length > 0) {
        if (currentRawIds.has(rawId)) repeatsRawId = true;
        groupRawIds.push(rawId);
      }
    }
    if (repeatsRawId && currentBatch.length > 0) {
      batches.push(currentBatch);
      currentBatch = [];
      currentRawIds = new Set<string>();
    }
    for (const loc of group) currentBatch.push(loc);
    for (const rawId of groupRawIds) currentRawIds.add(rawId);
  }
  if (currentBatch.length > 0) batches.push(currentBatch);

  for (const batch of batches) {
    const renamed = new Map<string, string>();
    const assigned = new Map<ElementNode, string>();

    for (const { node } of batch) {
      const rawId = (node as { readonly fieldId?: unknown }).fieldId;
      if (typeof rawId !== 'string' || rawId.length === 0) {
        const fresh = fieldNanoid();
        claimedIds.add(fresh);
        assigned.set(node, fresh);
      } else if (claimedIds.has(rawId) || forceRemapNodes.has(node)) {
        const fresh = fieldNanoid();
        claimedIds.add(fresh);
        assigned.set(node, fresh);
        if (!renamed.has(rawId)) renamed.set(rawId, fresh);
      } else {
        claimedIds.add(rawId);
      }
    }

    if (assigned.size === 0) continue;

    for (const { node, path, root } of batch) {
      const nextId = assigned.get(node);
      const rawCond = (node as { readonly condition?: unknown }).condition;
      const nextCond =
        renamed.size > 0 && isFieldCondition(rawCond)
          ? remapFieldCondition(rawCond, (ref) => renamed.get(ref))
          : undefined;
      const condChanged = nextCond !== undefined && nextCond !== rawCond;
      if (nextId !== undefined || condChanged) {
        nodesSet(
          tx,
          {
            ...(nextId !== undefined ? { fieldId: nextId } : {}),
            ...(condChanged ? { condition: nextCond } : {}),
          },
          { at: path, root }
        );
      }
    }
  }
}

/** Creates the editor capability slot enforcing field fill-mode constraints. */
export function createFieldCapability(
  options?: FieldPluginOptions,
  fieldType = FIELD_TYPE
): CapabilitySlot<FieldCapabilityState, FieldInternalPortApi> {
  return {
    createSessionState: (host) => {
      const rawInit =
        typeof options?.initialState === 'function'
          ? (
              options.initialState as () => {
                readonly fillRole?: string | null;
              }
            )()
          : options?.initialState;
      const fallbackRole = rawInit?.fillRole ?? null;
      let boundRoleGetter: (() => string | null) | null = null;
      const getFillRole = (): string | null =>
        boundRoleGetter ? boundRoleGetter() : fallbackRole;

      const state: FieldCapabilityState & {
        emittedPersistedEffect: boolean;
      } = {
        activeTxDepth: 0,
        emittedPersistedEffect: false,
        lastCommittedRole: fallbackRole,
        startRole: fallbackRole,
        switchedMidTx: false,
      };

      let boundStore: StateStore<{ fillRole: string | null }> | null = null;
      const portApi: FieldInternalPortApi = {
        bindRoleStore: (store) => {
          const getter = () => store.get('fillRole') ?? null;
          boundRoleGetter = getter;
          boundStore = store;
          state.lastCommittedRole = getter();
          const unsubscribe = store.subscribe((current, previous) => {
            if (
              (current.fillRole ?? null) !== (previous.fillRole ?? null) &&
              host.isInTransaction?.()
            ) {
              state.switchedMidTx = true;
            }
          });
          return () => {
            unsubscribe();
            if (boundRoleGetter === getter) boundRoleGetter = null;
            if (boundStore === store) boundStore = null;
          };
        },
        getFieldType: () => fieldType,
        getFillRole,
        getStore: () => boundStore,
      };

      host.registerPort(FIELD_INTERNAL_PORT, portApi);

      return {
        api: portApi,
        beforeCommit: (draft) => {
          const isRemote =
            (draft.meta.origin === 'sync:remote' &&
              isTrustedRemoteActive(host)) ||
            Boolean(draft.meta.tags?.includes('collaboration'));
          if (
            isRemote ||
            (draft.meta.origin === 'editor:init' && isTrustedEditorInit(host))
          ) {
            return { allow: true };
          }

          const role = getFillRole();

          if (
            Array.isArray(draft.meta.effects) &&
            draft.meta.effects.some((effect) => effect.type === refusedFill)
          ) {
            return { allow: false, reason: 'field-fill' };
          }
          if (state.switchedMidTx) {
            return { allow: false, reason: 'field-fill:role-switched' };
          }

          const isHistoric =
            draft.meta.origin === 'history:undo' ||
            draft.meta.origin === 'history:redo' ||
            Boolean(draft.meta.tags?.includes('historic'));
          const isReplace =
            draft.replaced || draft.meta.origin === 'value:replace';

          if (!isHistoric && !isReplace) {
            const authored = host.getPort(AuthoredPolicyPort);
            if (
              authored &&
              hasPendingDeleteValueWrite(
                draft.before,
                draft.after,
                draft.steps,
                authored,
                fieldType
              )
            ) {
              return { allow: false, reason: 'field-fill:pending-delete' };
            }
          }

          if (role === null) return { allow: true };

          if (
            draft.meta.origin === 'kit:reconfigure' ||
            (isHistoric &&
              Array.isArray(draft.meta.effects) &&
              draft.meta.effects.length > 0)
          ) {
            return { allow: false, reason: 'field-fill' };
          }

          if (isReplace) {
            return { allow: false, reason: 'field-fill:replace' };
          }

          if (
            state.emittedPersistedEffect ||
            (Array.isArray(draft.meta.effects) &&
              draft.meta.effects.some(
                (effect) =>
                  typeof effect.type === 'object' &&
                  effect.type !== null &&
                  'persist' in effect.type &&
                  Boolean(
                    (effect.type as { readonly persist?: unknown }).persist
                  )
              ))
          ) {
            return { allow: false, reason: 'field-fill:persisted-effect' };
          }

          if (draft.steps.every((step) => step.kind === 'setSelection')) {
            return { allow: true };
          }

          const authored = host.getPort(AuthoredPolicyPort);
          let curDoc: DocumentValue = draft.before;
          for (let i = 0; i < draft.steps.length; i += 1) {
            const step = draft.steps[i];
            if (step.kind === 'setSelection') continue;
            if (step.kind !== 'setProps') {
              return { allow: false, reason: 'field-fill' };
            }
            if (!isFieldValueOnlySetPropsStep(step, curDoc, role, fieldType)) {
              return { allow: false, reason: 'field-fill' };
            }
            if (authored) {
              const targetNode = getNodeAtDoc(curDoc, step.path, step.root);
              if (
                targetNode &&
                authored
                  .reviewOf?.(targetNode)
                  ?.marks?.some(
                    (mark) =>
                      mark.kind === 'delete' ||
                      (mark.kind === 'format' && mark.key === 'value')
                  )
              ) {
                return { allow: false, reason: 'field-fill:pending-value' };
              }
            }
            if (i + 1 < draft.steps.length) {
              curDoc = applyStep(curDoc, step);
            }
          }

          return { allow: true };
        },
        interceptTx: (tx, next) => {
          const isOutermost = state.activeTxDepth === 0;
          state.activeTxDepth += 1;
          const startRole = getFillRole();
          if (isOutermost) {
            state.emittedPersistedEffect = false;
            state.startRole = startRole;
            state.switchedMidTx = false;
            if (startRole !== state.lastCommittedRole) {
              tx.tags.add('history-push');
            }
          }
          const origEmit =
            isOutermost && typeof tx.emit === 'function' ? tx.emit : null;
          if (origEmit) {
            (tx as { emit: Transaction['emit'] }).emit = (type, value) => {
              if (
                typeof type === 'object' &&
                type !== null &&
                'persist' in type &&
                Boolean((type as { readonly persist?: unknown }).persist)
              ) {
                state.emittedPersistedEffect = true;
              }
              origEmit.call(tx, type, value);
            };
          }
          const existingFieldNodes =
            isOutermost && startRole === null
              ? new WeakSet<ElementNode>(
                  collectDocFieldNodes(tx.getValue(), fieldType)
                )
              : null;
          try {
            next();
            if (getFillRole() !== state.startRole) {
              state.switchedMidTx = true;
            }
            if (
              isOutermost &&
              existingFieldNodes !== null &&
              getFillRole() === null &&
              !state.switchedMidTx
            ) {
              const draft = getTxDraft(tx);
              const replaceSliceRanges = draft
                ? replaceSliceRangesByDraft.get(draft)
                : undefined;
              if (draft) replaceSliceRangesByDraft.delete(draft);
              remapPastedFieldIdsInTx(
                tx,
                existingFieldNodes,
                fieldType,
                replaceSliceRanges ?? []
              );
            }
          } finally {
            if (origEmit) {
              (tx as { emit: Transaction['emit'] }).emit = origEmit;
            }
            state.activeTxDepth = Math.max(0, state.activeTxDepth - 1);
          }
        },
        onAbort: () => {
          state.emittedPersistedEffect = false;
          state.switchedMidTx = false;
        },
        onCommit: (commit) => {
          state.emittedPersistedEffect = false;
          state.switchedMidTx = false;
          if (!commit.docChanged) return;
          if (
            commit.steps.every(
              (step) =>
                step.kind === 'setSelection' ||
                (step.kind === 'setProps' &&
                  Object.keys(step.next).every((key) => key === 'value') &&
                  Object.keys(step.prev).every((key) => key === 'value'))
            )
          ) {
            reuseFieldNames(commit.before, commit.after);
          }
          const isHistoric =
            commit.meta.origin === 'history:undo' ||
            commit.meta.origin === 'history:redo' ||
            Boolean(commit.meta.tags?.includes('historic'));
          if (isHistoric || commit.changed.has('replace')) {
            state.lastCommittedRole = UNKNOWN_FILL_MODE;
          } else if (
            !commit.tags.includes('history-skip') &&
            !commit.tags.includes('history-merge') &&
            !commit.tags.includes('collaboration')
          ) {
            state.lastCommittedRole = getFillRole();
          }
        },
        state,
      };
    },
    hookMask: HOOK_BEFORE_COMMIT | HOOK_INTERCEPT_TX | HOOK_ON_COMMIT,
    id: FIELD_CAPABILITY_ID,
    priority: 6,
  };
}

function checkConditionAgainst(
  condition: FieldCondition,
  lookup: (fieldId: string) => FieldElement | undefined,
  before?: FieldElement,
  after?: FieldElement
): void {
  const prior = new Map<string, FieldProblem>();

  if (before?.condition) {
    for (const entry of conditionTests(before.condition)) {
      const problem = conditionProblem(
        entry,
        entry.ref === before.fieldId ? before : lookup(entry.ref)
      );

      if (problem) prior.set(conditionTestKey(entry), problem);
    }
  }

  for (const entry of conditionTests(condition)) {
    const problem = conditionProblem(
      entry,
      entry.ref === after?.fieldId ? after : lookup(entry.ref)
    );

    if (problem && prior.get(conditionTestKey(entry)) !== problem) {
      throw refusal(`its condition has ${problem}`);
    }
  }
}

function stripUndefinedProps<T extends Record<string, unknown>>(
  obj: T
): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value;
  }
  return out as Partial<T>;
}

function applyFieldInsert(
  tx: Transaction,
  settings: FieldSettings,
  options?: Readonly<{
    readonly at?: unknown;
    readonly root?: string;
    readonly select?: boolean;
    readonly [key: string]: unknown;
  }>,
  fieldType = FIELD_TYPE
): string {
  if ('fieldId' in settings) {
    throw refusal('fieldId is not a setting');
  }

  const [unfit] = unfitSettings(settings);
  if (unfit) {
    throw refusal(`${unfit} does not fit a ${settings.kind} field`);
  }

  const { lookup } = collectLocatedFields(tx.getValue(), fieldType);
  if (
    settings.condition !== undefined &&
    isFieldCondition(settings.condition)
  ) {
    checkConditionAgainst(settings.condition, lookup);
  }

  const fieldId = fieldNanoid();
  const fieldNode: FieldElement = {
    ...(stripUndefinedProps(
      settings as Record<string, unknown>
    ) as FieldSettings),
    children: [{ text: '' }],
    fieldId,
    type: fieldType as 'field',
  };

  const shouldSelect = options?.select !== false;

  if (options?.at !== undefined) {
    nodesInsert(tx, fieldNode, options);
    if (shouldSelect) {
      const inserted = collectLocatedFields(tx.getValue(), fieldType).byId.get(
        fieldId
      );
      if (inserted && inserted.path.length >= 2) {
        const parentPath = inserted.path.slice(0, -1);
        const fieldIdx = inserted.path.at(-1) ?? 0;
        const parent = getNodeAtDoc(tx.getValue(), parentPath, inserted.root);
        if (parent && isElementNode(parent)) {
          const nextSib = parent.children[fieldIdx + 1];
          if (!nextSib || !isTextNode(nextSib)) {
            nodesInsert(tx, [{ text: '' }], {
              at: [...parentPath, fieldIdx + 1],
              root: inserted.root,
            });
          }
          const afterPath = [...parentPath, fieldIdx + 1];
          tx.setSelection({
            anchor: { offset: 0, path: afterPath },
            focus: { offset: 0, path: afterPath },
            kind: 'text',
            ...(inserted.root ? { root: inserted.root } : {}),
          });
        }
      }
    }
    return fieldId;
  }

  const sel = tx.selection();
  if (
    sel?.kind === 'text' &&
    sel.anchor.path.length >= 2 &&
    (options?.root === undefined || options.root === sel.root)
  ) {
    const targetRoot = options?.root ?? sel.root;
    const before = tx.getValue();
    nodesInsert(tx, fieldNode, {
      ...(targetRoot !== undefined ? { root: targetRoot } : {}),
      select: false,
    });
    if (tx.getValue() !== before) {
      return fieldId;
    }
  }

  const targetRoot = options?.root;
  const blockIdx = tx.children(targetRoot).length;
  nodesInsert(
    tx,
    [{ children: [{ text: '' }, fieldNode, { text: '' }], type: 'paragraph' }],
    { at: [blockIdx], root: targetRoot }
  );
  if (shouldSelect) {
    tx.setSelection({
      anchor: { offset: 0, path: [blockIdx, 2] },
      focus: { offset: 0, path: [blockIdx, 2] },
      kind: 'text',
      ...(targetRoot ? { root: targetRoot } : {}),
    });
  }
  return fieldId;
}

function applyFieldUpdate(
  editor: Editor,
  tx: Transaction,
  store: StateStore<{ fillRole: string | null }>,
  fieldId: string,
  patch: FieldPatch,
  fieldType = FIELD_TYPE
): boolean {
  if ('fieldId' in patch) {
    throw refusal('fieldId is not a setting');
  }

  const role = store.get('fillRole') ?? null;
  const isCollaboration = Boolean(tx.tags?.has?.('collaboration'));
  const before = tx.getValue();
  const draft =
    before === valueGet(editor)
      ? undefined
      : collectLocatedFields(before, fieldType);
  const lookup =
    draft?.lookup ??
    ((id: string) => locateFieldById(editor, id, fieldType)?.node);
  const located = draft
    ? draft.byId.get(fieldId)
    : locateFieldById(editor, fieldId, fieldType);

  if (!located) {
    if (role !== null && !isCollaboration) {
      tx.emit(refusedFill, fieldId);
      return false;
    }
    throw refusal(`no field holds ${JSON.stringify(fieldId)}`);
  }

  const { node: field, path, root } = located;

  const next = { ...field, ...patch } as FieldElement;
  const unfit = unfitSettings(next);
  const named = unfit.find((setting) => setting in patch);

  if (named) {
    if (role !== null && !isCollaboration) {
      tx.emit(refusedFill, fieldId);
      return false;
    }
    throw refusal(`${named} does not fit a ${next.kind} field`);
  }

  const reshaped = 'kind' in patch || 'max' in patch || 'options' in patch;

  if (patch.condition !== undefined && isFieldCondition(patch.condition)) {
    checkConditionAgainst(patch.condition, lookup, field, next);

    const beforeRefs = new Set(conditionRefs(field.condition));
    const addedRefs = new Set(
      conditionRefs(patch.condition).filter((ref) => !beforeRefs.has(ref))
    );

    if (
      addedRefs.size > 0 &&
      conditionGraph((id) => (id === fieldId ? next : lookup(id))).reaches(
        next,
        fieldId,
        addedRefs
      )
    ) {
      throw refusal('its condition closes a loop');
    }
  } else if (
    !('condition' in patch) &&
    reshaped &&
    field.condition &&
    isFieldCondition(field.condition)
  ) {
    checkConditionAgainst(field.condition, lookup, field, next);
  }

  const dropped = unfit.filter((setting) =>
    next.kind !== field.kind
      ? true
      : setting === 'value' && ('max' in patch || 'options' in patch)
  );

  const patchToApply: Record<string, unknown> = {
    ...patch,
    ...(dropped.length > 0
      ? Object.fromEntries(dropped.map((setting) => [setting, undefined]))
      : {}),
  };

  nodesSet(tx, patchToApply, { at: path, root: root ?? 'main' });

  if (!('value' in patch)) return true;

  const afterDoc = tx.getValue();
  const afterFields = collectLocatedFields(afterDoc, fieldType);
  const written = afterFields.byId.get(fieldId)?.node;
  if (!written || written.name === undefined) return true;

  const valueOnly = Object.keys(patchToApply).every((key) => key === 'value');
  const nameIndex = sharedFieldNamesForDoc(
    valueOnly ? before : afterDoc,
    () => afterFields.nodes
  );
  if (
    !nameProblems(written, nameIndex, afterFields.lookup).includes(
      'name-conflict'
    )
  ) {
    for (const siblingId of nameIndex.byRole
      .get(written.role)
      ?.get(written.name) ?? []) {
      if (siblingId === fieldId) continue;
      const sibling = afterFields.byId.get(siblingId);
      if (sibling) {
        nodesSet(
          tx,
          { value: written.value },
          { at: sibling.path, root: sibling.root ?? 'main' }
        );
      }
    }
  }

  if (valueOnly) reuseFieldNames(before, tx.getValue());
  return true;
}

const fieldNode = {
  inline: true,
  properties: {
    condition: { kind: 'json', validate: isFieldCondition },
    fieldId: { kind: 'string' },
    kind: { kind: 'enum', required: true, values: FIELD_KINDS },
    label: { kind: 'string', required: true },
    max: { kind: 'number', validate: isMaxCount },
    min: { kind: 'number', validate: isMinCount },
    name: { kind: 'string', validate: isFieldName },
    options: { kind: 'json', validate: isFieldOptions },
    required: { kind: 'boolean' },
    role: { kind: 'string', required: true },
    value: { kind: 'json', validate: isFieldValue },
    wordInstruction: { kind: 'string' },
  },
  type: FIELD_TYPE,
  void: true,
} as const;

const defaultFieldOptions: FieldPluginOptions = { type: undefined };

const EMPTY_FIELD_STORE: StateStore<{ fillRole: string | null }> =
  /*#__PURE__*/
  Object.freeze({
    get: () => null,
    reset: () => {},
    set: () => {},
    snapshot: () => ({ fillRole: null }),
    subscribe: () => () => {},
  }) as unknown as StateStore<{ fillRole: string | null }>;

const isFieldEditor = (target: Editor | Transaction): target is Editor =>
  'tx' in target && typeof target.tx === 'function';

const resolveFieldTarget = (
  target: Editor | Transaction
): { readonly editor: Editor; readonly tx?: Transaction } => {
  if (isFieldEditor(target)) return { editor: target };
  const editor =
    getTxScope(target)?.txEditor ??
    (target as unknown as Record<symbol, Editor | undefined>)[
      TX_SURFACE_EDITOR
    ] ??
    (getTxDraft(target)?.params.editor as Editor | undefined);
  if (!editor) {
    throw new Error('Transaction is not bound to an editor.');
  }
  return { editor, tx: target };
};

const resolveFieldType = (editor: Editor, explicitType?: string): string => {
  if (explicitType) return explicitType;
  const fromPort = editor.getPort(FIELD_INTERNAL_PORT)?.getFieldType();
  if (fromPort) return fromPort;
  const fromPlugin = pluginOptions<{ readonly type?: string }>(
    editor,
    FIELD_TYPE
  )?.type;
  return typeof fromPlugin === 'string' && fromPlugin.length > 0
    ? fromPlugin
    : FIELD_TYPE;
};

const resolveFieldStore = (
  editor: Editor,
  store?: unknown
): StateStore<{ fillRole: string | null }> => {
  if (
    store &&
    typeof (store as StateStore<{ fillRole: string | null }>).get === 'function'
  ) {
    return store as StateStore<{ fillRole: string | null }>;
  }
  return (
    editor.getPort(FIELD_INTERNAL_PORT)?.getStore() ??
    getPluginStore<{ fillRole: string | null }>(editor, FIELD_TYPE) ??
    EMPTY_FIELD_STORE
  );
};

const txDraftCache = new WeakMap<
  Transaction,
  {
    doc: DocumentValue;
    fieldType: string;
    index: DocumentFieldIndex;
    source: DocumentValue;
  }
>();

const buildFieldReads = (
  editor: Editor,
  store?: unknown,
  fieldType = FIELD_TYPE,
  tx?: Transaction
) => {
  const draft = () => {
    if (!tx) return undefined;
    const source = tx.getValue();
    let cachedDraft = txDraftCache.get(tx);
    if (
      !cachedDraft ||
      cachedDraft.source !== source ||
      cachedDraft.fieldType !== fieldType
    ) {
      // Isolate provisional judgments even if the draft has not written yet.
      cachedDraft = {
        doc: { ...source },
        fieldType,
        index: collectLocatedFields(source, fieldType, valueGet(editor)),
        source,
      };
      txDraftCache.set(tx, cachedDraft);
    }
    return cachedDraft;
  };
  const document = () => draft()?.doc ?? valueGet(editor);
  const index = () =>
    draft()?.index ?? collectLocatedFields(valueGet(editor), fieldType);
  const fields = () =>
    readFieldReadsFromDoc(document(), fieldType, draft()?.index);
  const field = (fieldId: string): FieldRead | null =>
    readSingleField(editor, fieldId, fieldType, draft())?.read ?? null;
  const getRole = () =>
    resolveFieldStore(editor, store).get('fillRole') ?? null;

  return {
    conditionTargets: (fieldId: string): readonly string[] => {
      const { lookup, nodes } = index();
      return conditionTargets(fieldId, nodes, lookup);
    },
    evaluateCondition: (fieldId: string): boolean | null =>
      field(fieldId)?.applies ?? null,
    field,
    fields: (): readonly FieldRead[] => fields(),
    isFieldEditable: (fieldId: string): boolean => {
      if (editor.state.readOnly) return false;
      const located = tx
        ? index().byId.get(fieldId)
        : locateFieldById(editor, fieldId, fieldType);
      if (!located) return false;
      const role = getRole();
      if (role !== null && located.node.role !== role) return false;
      const authored = editor.getPort(AuthoredPolicyPort);
      if (authored) {
        if (
          getPendingDeletedFieldIds(document(), authored, fieldType).has(
            fieldId
          )
        ) {
          return false;
        }
        if (
          authored
            .reviewOf?.(located.node)
            ?.marks?.some(
              (m) =>
                m.kind === 'delete' ||
                (m.kind === 'format' && m.key === 'value')
            )
        ) {
          return false;
        }
      }
      return true;
    },
    missingRequired: (role?: string): readonly FieldRead[] =>
      fields().filter(
        ({ applies, node }) =>
          (role === undefined || node.role === role) &&
          node.required === true &&
          applies === true &&
          !fillsField(node, node.value)
      ),
    submission: (role: string): FieldSubmission => {
      const { lookup, nodes } = index();
      const values: Record<string, FieldValue> = Object.create(null);

      for (const node of nodes) {
        if (
          node.role === role &&
          isFieldValue(node.value) &&
          lookup(node.fieldId) === node
        ) {
          values[node.fieldId] = Array.isArray(node.value)
            ? [...node.value]
            : node.value;
        }
      }

      return { role, values };
    },
    values: (role?: string): Readonly<Record<string, FieldValue>> => {
      const { lookup, nodes } = index();
      const values: Record<string, FieldValue> = Object.create(null);

      for (const node of nodes) {
        if (
          (role === undefined || node.role === role) &&
          isFieldValue(node.value) &&
          lookup(node.fieldId) === node
        ) {
          values[node.fieldId] = Array.isArray(node.value)
            ? [...node.value]
            : node.value;
        }
      }

      return values;
    },
  };
};

/**
 * Fields: inline voids that each collect one value of a kind and hold a
 * document-wide unique `fieldId`. A field's `condition` names another field
 * by that id, so a paste that copies both names the copy.
 */
export const FieldPlugin = definePlugin<FieldPluginOptions>({
  build: ({ options }) => {
    const fieldType = options.type ?? FIELD_TYPE;
    return [
      provide(pluginStoreFacet, {
        initialState: () => {
          const rawInit =
            typeof options.initialState === 'function'
              ? (
                  options.initialState as () => {
                    readonly fillRole?: string | null;
                  }
                )()
              : options.initialState;
          return {
            fillRole: rawInit?.fillRole ?? null,
          };
        },
        key: FIELD_TYPE,
      }),
      provide(capabilityFacet, createFieldCapability(options, fieldType)),
      override(
        ReplaceSlice,
        ({ next, tx }) => {
          const start = tx.steps.length;
          const result = next();
          const end = tx.steps.length;
          if (end > start) {
            const { editor } = resolveFieldTarget(tx);
            if (!isEditorDryRun(editor)) {
              const draft = getTxDraft(tx);
              if (draft) {
                const ranges = replaceSliceRangesByDraft.get(draft);
                if (ranges) ranges.push([start, end]);
                else replaceSliceRangesByDraft.set(draft, [[start, end]]);
              }
            }
          }
          return result;
        },
        { precedence: 'high' }
      ),
      schemaContribution(
        {
          element: { ...fieldNode, type: fieldType },
        },
        FIELD_TYPE
      ),
      provide(lifecycleFacet, {
        key: FIELD_TYPE,
        mount: ({ editor }) => {
          const store = getPluginStore<{ fillRole: string | null }>(
            editor,
            FIELD_TYPE
          );
          for (const node of collectDocFieldNodes(
            valueGet(editor),
            fieldType
          )) {
            if (Object.hasOwn(node, 'defaultValue')) {
              throw new EditorSchemaValidationError(
                'Unknown element property "defaultValue" on field.'
              );
            }
          }
          const cleanups: Array<() => void> = [];
          cleanups.push(requireParsedIds(editor, fieldType));
          const port = editor.getPort(FIELD_INTERNAL_PORT);
          if (port) {
            cleanups.push(port.bindRoleStore(store));
          }

          cleanups.push(
            registerFieldAccessReader(editor, (reader, fieldId) => {
              const found = readSingleField(reader, fieldId, fieldType);
              if (!found) return null;

              const { located, read } = found;
              const locked = Boolean(
                reader
                  .getPort(LockPolicyPort)
                  ?.isPathLocked(located.path, located.root)
              );
              let waitsForReview = false;
              const authored = reader.getPort(AuthoredPolicyPort);
              if (authored) {
                waitsForReview =
                  getPendingDeletedFieldIds(
                    valueGet(reader),
                    authored,
                    fieldType
                  ).has(fieldId) ||
                  Boolean(
                    authored
                      .reviewOf?.(located.node)
                      ?.marks?.some(
                        (mark) =>
                          mark.kind === 'delete' ||
                          (mark.kind === 'format' && mark.key === 'value')
                      )
                  );
              }

              return {
                ...read,
                locked,
                waitsForReview,
              };
            })
          );

          return () => {
            for (let i = cleanups.length - 1; i >= 0; i -= 1) {
              cleanups[i]();
            }
          };
        },
      }),
      lockWriteExemption({
        allow: (rawCtx) => {
          if (!rawCtx || typeof rawCtx !== 'object') return false;
          const {
            editor: ctxEditor,
            element,
            modifications,
          } = rawCtx as {
            readonly editor?: Editor;
            readonly element?: Descendant;
            readonly modifications?: unknown;
          };
          if (!isFieldElementNode(element, fieldType)) return false;
          const role =
            ctxEditor?.getPort?.(FIELD_INTERNAL_PORT)?.getFillRole() ?? null;
          if (role !== null && element.role !== role) return false;

          if (Array.isArray(modifications)) {
            if (modifications.length === 0) return false;
            return modifications.every((mod) => {
              if (!mod || typeof mod !== 'object') return false;
              const { key, type, value, values } = mod as {
                readonly key?: unknown;
                readonly type?: unknown;
                readonly value?: unknown;
                readonly values?: unknown;
              };
              if (key === 'value') {
                return (
                  type === 'unset' ||
                  (type === 'set' && fitsField(element, value))
                );
              }
              if (
                role === null &&
                key === 'authored' &&
                typeof type === 'string'
              ) {
                return isAuthoredFormatOnlyPropertyWrite(
                  element,
                  { key, type, value, values },
                  ['value']
                );
              }
              return false;
            });
          }

          if (!modifications || typeof modifications !== 'object') return false;
          const entries = Object.entries(
            modifications as Readonly<Record<string, unknown>>
          );
          if (entries.length === 0) return false;
          return entries.every(([key, value]) => {
            if (key === 'value') {
              return value === undefined || fitsField(element, value);
            }
            if (role === null && key === 'authored') {
              return isAuthoredFormatOnlyPropertyWrite(
                element,
                { key, type: 'set', value },
                ['value']
              );
            }
            return false;
          });
        },
        id: 'field-value',
      }),
      provide(domElementSpecFacet, {
        renderer: (el: ElementNode) => ({
          attrs: {
            'data-field-id': typeof el.fieldId === 'string' ? el.fieldId : '',
            'data-field-kind': typeof el.kind === 'string' ? el.kind : 'text',
            'data-field-name': typeof el.name === 'string' ? el.name : '',
          },
          tag: 'span',
          void: true,
        }),
        type: fieldType,
      }),
      docxRule(fieldType, {
        decode: ({
          node,
        }: Readonly<{
          node: Readonly<{ instruction: string; text?: string }>;
        }>) => {
          const instruction = node.instruction.trim();
          if (!instruction) return undefined;
          const keyword =
            instruction.split(/\s+/, 1)[0]?.toUpperCase() ?? 'FIELD';

          return {
            children: [{ text: '' }],
            fieldId: fieldNanoid(),
            kind: 'text' as const,
            label: keyword,
            role: 'word',
            type: fieldType,
            ...(node.text ? { value: node.text } : {}),
            wordInstruction: instruction,
          };
        },
        encode: ({
          node,
          report,
        }: Readonly<{
          node: FieldElement;
          report?: (diag: Readonly<Record<string, unknown>>) => void;
        }>) => {
          if (
            typeof node.wordInstruction === 'string' &&
            node.wordInstruction.trim()
          ) {
            return {
              instruction: node.wordInstruction.trim(),
              kind: 'wordField' as const,
              text: typeof node.value === 'string' ? node.value : '',
            };
          }
          report?.({
            code: 'property-dropped',
            feature: 'field',
            impact: 'lossy',
            message:
              'Word keeps each field answer and drops its name and settings.',
          });

          return {
            kind: 'text' as const,
            text: fieldText({ node }),
          };
        },
        node: 'wordField',
      } as unknown as CodecEntry),
      htmlRule(fieldType, {
        decode: ({
          element,
          preserve,
        }: Readonly<{
          element: Readonly<{ getAttribute: (name: string) => string | null }>;
          preserve?: (...attrs: string[]) => void;
        }>) => {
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
            preserve?.(attribute);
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
          if (minOne) preserve?.('data-editor-html-field-min');

          const min = minOne
            ? undefined
            : claimIfValid('data-editor-html-field-min', isMinCount);
          const fieldOptions = claimIfValid(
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

          if (named) preserve?.('data-editor-html-field-name');
          preserve?.(
            'data-editor-html-field-id',
            'data-editor-html-field-kind',
            'data-editor-html-field-label',
            'data-editor-html-field-role'
          );

          return {
            children: [{ text: '' }],
            ...(condition === undefined ? {} : { condition }),
            fieldId: fieldId ?? fieldNanoid(),
            kind,
            label,
            ...(max === undefined ? {} : { max }),
            ...(min === undefined ? {} : { min }),
            ...(named ? { name } : {}),
            ...(fieldOptions === undefined ? {} : { options: fieldOptions }),
            ...(minOne
              ? { required: true }
              : required === undefined
                ? {}
                : { required }),
            role,
            type: fieldType,
            ...(value === undefined ? {} : { value }),
          };
        },
        encode: ({
          content,
          node,
          preserve,
        }: Readonly<{
          content?: unknown;
          node: FieldElement;
          preserve?: (...keys: string[]) => void;
        }>) => {
          preserve?.(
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
            attributes: serializeFieldHtmlAttributes(node),
            children:
              content !== undefined
                ? [content, { text: fieldText({ node }) }]
                : [{ text: fieldText({ node }) }],
            tag: 'span',
          };
        },
        match: [
          { attributes: { 'data-editor-html-field-kind': true }, tag: 'span' },
        ],
        serialize: (node: unknown) => serializeFieldHtml(node as FieldElement),
      } as unknown as CodecEntry),
      markdownRule(fieldType, {
        decode: ({
          node,
          readTagAttributes,
          refuse,
        }: Readonly<{
          node: Record<string, unknown>;
          readTagAttributes: (override?: Record<string, unknown>) => {
            readonly attributes: Record<string, unknown>;
            readonly properties: Record<string, unknown>;
          };
          refuse: (reason: string) => unknown;
        }>) => {
          const rawAttrs =
            'attributes' in node && Array.isArray(node.attributes)
              ? (node.attributes as Array<Record<string, unknown>>)
              : [];
          const readAttrRaw = (attr: Record<string, unknown>) => {
            if (attr.type !== 'mdxJsxAttribute') return undefined;
            if (typeof attr.value === 'string') return attr.value;
            if (
              typeof attr.value === 'object' &&
              attr.value !== null &&
              'value' in attr.value &&
              typeof (attr.value as { value?: unknown }).value === 'string'
            ) {
              return (attr.value as { value: string }).value;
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
            type: fieldType,
          };
        },
        encode: ({
          encodeAttributes,
          encodeNodeAttributes,
          node,
        }: Readonly<{
          encodeAttributes: (
            attrs: Record<string, unknown>
          ) => readonly unknown[];
          encodeNodeAttributes: () => ReadonlyArray<{ name: string }>;
          node: FieldElement;
        }>) => ({
          attributes: [
            ...encodeNodeAttributes().filter((attr) => attr.name !== 'fieldId'),
            ...encodeAttributes({ fieldId: node.fieldId }),
          ],
          children: [],
          name: fieldType,
          type: 'mdxJsxTextElement',
        }),
        tag: fieldType,
      } as unknown as CodecEntry),
      plainTextRule(fieldType, {
        encode: fieldText,
      } as unknown as CodecEntry),
      provide(renderStaticFacet, {
        options,
        render: (node) => serializeFieldHtml(node as FieldElement),
        type: fieldType,
      }),
    ];
  },
  key: FIELD_TYPE,
  options: defaultFieldOptions,
});

/** Placement options for inserting a field element via `fieldInsert`. */
export type FieldInsertOptions = Readonly<{
  at?: unknown;
  root?: string;
  select?: boolean;
  [key: string]: unknown;
}>;

/** Returns the field IDs that `fieldId` can safely target in its visibility condition without creating a cycle. */
export const fieldConditionTargets = (
  target: Editor | Transaction,
  fieldId: string
): readonly string[] => {
  const { editor, tx } = resolveFieldTarget(target);
  return buildFieldReads(
    editor,
    undefined,
    resolveFieldType(editor),
    tx
  ).conditionTargets(fieldId);
};

/** Evaluates whether `fieldId`'s visibility condition applies, or `null` if the field does not exist. */
export const fieldEvaluateCondition = (
  target: Editor | Transaction,
  fieldId: string
): boolean | null => {
  const { editor, tx } = resolveFieldTarget(target);
  return buildFieldReads(
    editor,
    undefined,
    resolveFieldType(editor),
    tx
  ).evaluateCondition(fieldId);
};

/** Reads the field node, validation problems, and condition status for `fieldId`, or `null` if missing. */
export const fieldRead = (
  target: Editor | Transaction,
  fieldId: string
): FieldRead | null => {
  const { editor, tx } = resolveFieldTarget(target);
  return buildFieldReads(editor, undefined, resolveFieldType(editor), tx).field(
    fieldId
  );
};

/** Lists all fields in document order with their validation problems and condition status. */
export const fieldList = (
  target: Editor | Transaction
): readonly FieldRead[] => {
  const { editor, tx } = resolveFieldTarget(target);
  return buildFieldReads(
    editor,
    undefined,
    resolveFieldType(editor),
    tx
  ).fields();
};

/** Returns whether `fieldId` can be edited under the current read-only, fill-role, and review state. */
export const isFieldEditable = (
  target: Editor | Transaction,
  fieldId: string
): boolean => {
  const { editor, tx } = resolveFieldTarget(target);
  return buildFieldReads(
    editor,
    undefined,
    resolveFieldType(editor),
    tx
  ).isFieldEditable(fieldId);
};

/** Lists required applicable fields that do not yet have a filled value, optionally filtered by `role`. */
export const fieldMissingRequired = (
  target: Editor | Transaction,
  role?: string
): readonly FieldRead[] => {
  const { editor, tx } = resolveFieldTarget(target);
  return buildFieldReads(
    editor,
    undefined,
    resolveFieldType(editor),
    tx
  ).missingRequired(role);
};

/** Collects a `FieldSubmission` payload of filled field values owned by `role` from `target`. */
export const fieldGetSubmission = (
  target: Editor | Transaction,
  role: string
): FieldSubmission => {
  const { editor, tx } = resolveFieldTarget(target);
  return buildFieldReads(
    editor,
    undefined,
    resolveFieldType(editor),
    tx
  ).submission(role);
};

/** Collects a map of field IDs to filled values from `target`, optionally filtered by `role`. */
export const fieldValues = (
  target: Editor | Transaction,
  role?: string
): Readonly<Record<string, FieldValue>> => {
  const { editor, tx } = resolveFieldTarget(target);
  return buildFieldReads(
    editor,
    undefined,
    resolveFieldType(editor),
    tx
  ).values(role);
};

/** Clears the value of `fieldId` on `target` (editor or active transaction). */
export const fieldClearValue = (
  target: Editor | Transaction,
  fieldId: string
): boolean => {
  const { editor, tx } = resolveFieldTarget(target);
  const store = resolveFieldStore(editor);
  const type = resolveFieldType(editor);
  if (tx) {
    return applyFieldUpdate(
      editor,
      tx,
      store,
      fieldId,
      { value: undefined },
      type
    );
  }
  let ok = false;
  const committed = editor.tx((innerTx) => {
    ok = applyFieldUpdate(
      editor,
      innerTx,
      store,
      fieldId,
      { value: undefined },
      type
    );
  });
  return committed !== null && ok;
};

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
  const { editor, tx } = resolveFieldTarget(target);
  const type = resolveFieldType(editor);
  if (tx) return applyFieldInsert(tx, settings, options, type);
  let fieldId: string | null = null;
  const committed = editor.tx((innerTx) => {
    fieldId = applyFieldInsert(innerTx, settings, options, type);
  });
  return committed !== null ? fieldId : null;
}

/** Patches settings or value properties of `fieldId` on `target` (editor or active transaction). */
export const fieldSet = (
  target: Editor | Transaction,
  fieldId: string,
  patch: FieldPatch
): boolean => {
  const { editor, tx } = resolveFieldTarget(target);
  const store = resolveFieldStore(editor);
  const type = resolveFieldType(editor);
  if (tx) return applyFieldUpdate(editor, tx, store, fieldId, patch, type);
  let ok = false;
  const committed = editor.tx((innerTx) => {
    ok = applyFieldUpdate(editor, innerTx, store, fieldId, patch, type);
  });
  return committed !== null && ok;
};

/** Sets the answer `value` of `fieldId` on `target` (editor or active transaction). */
export const fieldSetValue = (
  target: Editor | Transaction,
  fieldId: string,
  value: FieldValue | undefined
): boolean => {
  const { editor, tx } = resolveFieldTarget(target);
  const store = resolveFieldStore(editor);
  const type = resolveFieldType(editor);
  if (tx) return applyFieldUpdate(editor, tx, store, fieldId, { value }, type);
  let ok = false;
  const committed = editor.tx((innerTx) => {
    ok = applyFieldUpdate(editor, innerTx, store, fieldId, { value }, type);
  });
  return committed !== null && ok;
};

/** Updates settings or value properties of `fieldId` on `target` (alias of `fieldSet`). */
export const fieldUpdate = (
  target: Editor | Transaction,
  fieldId: string,
  patch: FieldPatch
): boolean => fieldSet(target, fieldId, patch);
