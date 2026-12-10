import type { EditorDocumentValue, RootKey } from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import type { Descendant } from '../interfaces/node';
import type { PropertyValueDescriptor } from '../interfaces/schema';
import type { Text } from '../interfaces/text';
import { readDocumentRootChildren } from '../internal/root-location';
import {
  type DocumentChange,
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
  getV4Steps,
} from './change/document-change';
import { isRecord, jsonEqual } from './change/json';
import { canonicalJsonKey } from './change/transform';
import { isInternalRecordSet, type V4Step } from './change/v4/types';
import { isNonPlainRecordSet, validateRecordAgainstSet } from './record-schema';
import {
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  recordSetIds,
} from './record-store';
import {
  type CompiledEditorSchema,
  type CompiledSchemaTargetContext,
  resolveCompiledSchemaProperty,
  resolveCompiledSchemaRoot,
  toCompiledTargetContext,
} from './schema-compiler';
import { createEditorSchemaValidationError } from './schema-validation';

type AcceptsValueFn = (
  descriptor: PropertyValueDescriptor,
  value: unknown
) => boolean;

type IndexedEl = Readonly<{
  ancestors: readonly Element[];
  element: Element;
  root: RootKey;
  type: string;
}>;

const SUFFIX = ' is not allowed under unknown: "preserve".';

function deny(
  code:
    | 'invalid-document'
    | 'invalid-property-value'
    | 'invalid-root'
    | 'unknown-element'
    | 'unknown-property',
  detail: string,
  root: RootKey = 'main'
): never {
  throw createEditorSchemaValidationError(code, `${detail}${SUFFIX}`, {
    path: [],
    root,
  });
}

const isEl = (node: unknown): node is Element =>
  isRecord(node) && Array.isArray(node.children);

const isTxt = (node: unknown): node is Text =>
  isRecord(node) && typeof node.text === 'string';

const typeOf = (node: unknown): string | null =>
  isEl(node) && typeof node.type === 'string' ? node.type : null;

const hasChildRoots = (el: Element): boolean => {
  const { childRoots } = el as { childRoots?: unknown };

  return isRecord(childRoots) && Object.keys(childRoots).length > 0;
};

const rootsOf = (
  value: EditorDocumentValue
): ReadonlyArray<readonly [RootKey, readonly Descendant[]]> => {
  const entries: Array<readonly [RootKey, readonly Descendant[]]> = [
    ['main', value.children],
  ];

  if (value.roots) {
    for (const [k, v] of Object.entries(value.roots)) entries.push([k, v]);
  }

  return entries;
};

const scanDoc = (
  schema: CompiledEditorSchema,
  value: EditorDocumentValue,
  wantIndex: boolean
) => {
  const allCounts = new Map<string, number>();
  const childRootCounts = new Map<string, number>();
  const ownedRoots = new Set<string>();
  const byId = new Map<string, IndexedEl>();

  const bump = (map: Map<string, number>, node: Element) => {
    const key = canonicalJsonKey(node);

    map.set(key, (map.get(key) ?? 0) + 1);
  };

  const scanNestedChildRoots = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!isEl(node)) continue;
      if (hasChildRoots(node)) bump(childRootCounts, node);
      scanNestedChildRoots(node.children);
    }
  };

  const visit = (
    nodes: readonly Descendant[],
    root: RootKey,
    ancestors: readonly Element[]
  ) => {
    for (const node of nodes) {
      if (!isEl(node)) continue;
      const type = typeOf(node);
      const compiled = type ? schema.elements.byType.get(type) : undefined;

      if (wantIndex && type !== null) {
        const { id } = node as { id?: unknown };

        if (typeof id === 'string') {
          byId.set(id, { ancestors, element: node, root, type });
        }
      }
      if (type !== null && !compiled) {
        bump(allCounts, node);
        if (hasChildRoots(node)) bump(childRootCounts, node);
        scanNestedChildRoots(node.children);
        continue;
      }
      if (compiled && compiled.contentRoots.size > 0) {
        const { childRoots } = node as { childRoots?: unknown };

        if (isRecord(childRoots)) {
          for (const slot of compiled.contentRoots.keys()) {
            if (!Object.hasOwn(childRoots, slot)) continue;
            const target = childRoots[slot];

            if (typeof target === 'string') {
              ownedRoots.add(target);
            }
          }
        }
      }
      visit(node.children, root, [node, ...ancestors]);
    }
  };

  for (const [root, children] of rootsOf(value)) visit(children, root, []);

  return { allCounts, byId, childRootCounts, ownedRoots };
};

const isReservedKey = (
  schema: CompiledEditorSchema,
  placement: 'element' | 'text',
  key: string,
  elType: string
): boolean => {
  if (placement === 'text') return key === 'text';
  if (key === 'children' || key === 'type') return true;
  if (key === 'id' && schema.reservedElementId !== null) return true;

  return (
    key === 'childRoots' &&
    (schema.elements.byType.get(elType)?.contentRoots.size ?? 0) > 0
  );
};

const checkProp = (
  schema: CompiledEditorSchema,
  placement: 'element' | 'text',
  key: string,
  value: unknown,
  ctx: CompiledSchemaTargetContext,
  root: RootKey,
  accepts: AcceptsValueFn | null
) => {
  if (isReservedKey(schema, placement, key, ctx.type)) return;
  const prop = resolveCompiledSchemaProperty(schema, placement, key, ctx);

  if (!prop) {
    const lookup = schema.properties.lookup[placement];
    const hasDeclaredKey =
      lookup.exact.has(key) ||
      lookup.prefixes.some((entry) => key.startsWith(entry.prefix));

    deny(
      'unknown-property',
      hasDeclaredKey
        ? `Local write to ${placement} property "${key}" cannot target "${ctx.type}"`
        : `Local write to undeclared or disallowed ${placement} property "${key}" on "${ctx.type}"`,
      root
    );
  }
  if (accepts && value !== undefined && !accepts(prop.descriptor, value)) {
    deny(
      'invalid-property-value',
      `Local write of disallowed value for ${placement} property "${key}" on "${ctx.type}"`,
      root
    );
  }
};

const propAllowed = (
  schema: CompiledEditorSchema,
  placement: 'element' | 'text',
  key: string,
  value: unknown,
  ctx: CompiledSchemaTargetContext,
  accepts: AcceptsValueFn
): boolean => {
  const prop = resolveCompiledSchemaProperty(schema, placement, key, ctx);

  return Boolean(
    prop && (value === undefined || accepts(prop.descriptor, value))
  );
};

const assertClosedNode = (
  schema: CompiledEditorSchema,
  node: Descendant,
  root: RootKey,
  ancestors: readonly Element[],
  accepts: AcceptsValueFn
) => {
  if (isTxt(node)) {
    const parentType = ancestors[0] ? typeOf(ancestors[0]) : null;

    if (!parentType) return;
    const ctx = toCompiledTargetContext(parentType, {
      ancestors: ancestors.slice(1),
      root,
    });

    for (const [k, v] of Object.entries(node)) {
      checkProp(schema, 'text', k, v, ctx, root, accepts);
    }

    return;
  }
  const type = typeOf(node);

  if (!type || !schema.elements.byType.has(type)) {
    deny(
      'unknown-element',
      `Local write to undeclared element "${type ?? 'unknown'}"`,
      root
    );
  }
  const ctx = toCompiledTargetContext(type, { ancestors, root });

  for (const [k, v] of Object.entries(node)) {
    checkProp(schema, 'element', k, v, ctx, root, accepts);
  }
  for (const child of node.children) {
    assertClosedNode(schema, child, root, [node, ...ancestors], accepts);
  }
};

const hasMarkAtOffset = (
  el: Element,
  offset: number,
  key: string,
  expected: string
): boolean => {
  let cursor = 0;

  for (const child of el.children) {
    if (!isTxt(child)) {
      cursor += 1;
      continue;
    }
    const end = cursor + child.text.length;

    if (offset >= cursor && offset <= end) {
      const rec = child as unknown as Record<string, unknown>;

      if (Object.hasOwn(rec, key) && canonicalJsonKey(rec[key]) === expected) {
        return true;
      }
    }
    cursor = end;
  }

  return false;
};

const assertV4StepsClosed = (
  schema: CompiledEditorSchema,
  beforeById: ReadonlyMap<string, IndexedEl>,
  afterById: ReadonlyMap<string, IndexedEl>,
  steps: readonly V4Step[],
  accepts: AcceptsValueFn
) => {
  const resolve = (id: string) => afterById.get(id) ?? beforeById.get(id);

  for (const step of steps) {
    switch (step.op) {
      case 'insert_node': {
        const parent = 'root' in step.to ? undefined : resolve(step.to.id);

        assertClosedNode(
          schema,
          step.node as unknown as Descendant,
          'root' in step.to ? step.to.root : (parent?.root ?? 'main'),
          parent ? [parent.element, ...parent.ancestors] : [],
          accepts
        );
        break;
      }
      case 'wrap_inline': {
        const target = resolve(step.target);

        assertClosedNode(
          schema,
          step.node as unknown as Descendant,
          target?.root ?? 'main',
          target ? [target.element, ...target.ancestors] : [],
          accepts
        );
        break;
      }
      case 'set_props':
      case 'split_node': {
        const beforeTarget = beforeById.get(step.id);

        if (beforeTarget && !schema.elements.byType.has(beforeTarget.type)) {
          deny(
            'unknown-element',
            `Local ${step.op === 'split_node' ? 'split' : 'property write'} on undeclared element "${beforeTarget.type}"`,
            beforeTarget.root
          );
        }
        const target =
          step.op === 'split_node'
            ? (resolve(step.newId) ?? resolve(step.id))
            : resolve(step.id);

        if (!target) break;
        const ctx = toCompiledTargetContext(target.type, {
          ancestors: target.ancestors,
          root: target.root,
        });
        const entries = step.op === 'set_props' ? step.set : step.props;
        const typeChanged =
          beforeTarget !== undefined && beforeTarget.type !== target.type;
        const prevEl =
          step.op === 'split_node' && !typeChanged
            ? (beforeById.get(step.id)?.element as
                | Record<string, unknown>
                | undefined)
            : undefined;

        for (const [k, v] of Object.entries(entries ?? {})) {
          if (k === 'type') {
            if (typeof v !== 'string' || !schema.elements.byType.has(v)) {
              deny(
                'unknown-element',
                `Local ${step.op === 'split_node' ? 'split into' : 'write to'} undeclared element type "${String(v)}"`,
                target.root
              );
            }
            continue;
          }
          if (
            prevEl &&
            Object.hasOwn(prevEl, k) &&
            canonicalJsonKey(prevEl[k]) === canonicalJsonKey(v)
          ) {
            continue;
          }
          checkProp(schema, 'element', k, v, ctx, target.root, accepts);
        }
        if (typeChanged) {
          const targetRec = target.element as Record<string, unknown>;

          for (const [k, v] of Object.entries(targetRec)) {
            if (isReservedKey(schema, 'element', k, ctx.type)) continue;
            checkProp(schema, 'element', k, v, ctx, target.root, accepts);
          }
        }
        if (step.op === 'set_props') {
          const targetRec = target.element as Record<string, unknown>;

          for (const k of Object.keys(step.add ?? {})) {
            checkProp(
              schema,
              'element',
              k,
              Object.hasOwn(targetRec, k) ? targetRec[k] : undefined,
              ctx,
              target.root,
              accepts
            );
          }
        }
        break;
      }
      case 'insert_text': {
        if (!step.marks) break;
        const target = resolve(step.target);

        if (!target) break;
        const ctx = toCompiledTargetContext(target.type, {
          ancestors: target.ancestors,
          root: target.root,
        });
        const beforeEl = beforeById.get(step.target)?.element;

        for (const [k, v] of Object.entries(step.marks)) {
          if (k === 'text') continue;
          if (propAllowed(schema, 'text', k, v, ctx, accepts)) continue;
          if (
            beforeEl &&
            hasMarkAtOffset(beforeEl, step.offset, k, canonicalJsonKey(v))
          ) {
            continue;
          }
          checkProp(schema, 'text', k, v, ctx, target.root, accepts);
        }
        break;
      }
      case 'format_text': {
        const target = resolve(step.target);

        if (!target) break;
        const ctx = toCompiledTargetContext(target.type, {
          ancestors: target.ancestors,
          root: target.root,
        });

        for (const [k, v] of Object.entries(step.set ?? {})) {
          checkProp(schema, 'text', k, v, ctx, target.root, accepts);
        }
        for (const [k, v] of Object.entries(step.add ?? {})) {
          checkProp(schema, 'text', k, v, ctx, target.root, accepts);
        }
        break;
      }
      case 'patch_record': {
        if (
          !isInternalRecordSet(step.recordSet) &&
          !schema.recordSets.has(step.recordSet)
        ) {
          deny(
            'invalid-document',
            `Local write to undeclared record set "${step.recordSet}"`
          );
        }
        break;
      }
      default: {
        break;
      }
    }
  }
};

const assertStructuralLocalPropsClosed = (
  schema: CompiledEditorSchema,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  beforeById: ReadonlyMap<string, IndexedEl>,
  accepts: AcceptsValueFn
) => {
  const beforeRefs = new Set<object>();
  const beforeByPath = new Map<string, Element>();

  const recordBefore = (
    nodes: readonly Descendant[],
    root: RootKey,
    prefix: string
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      beforeRefs.add(node);
      if (isEl(node)) {
        beforeByPath.set(`${root}:${prefix}${i}`, node);
        recordBefore(node.children, root, `${prefix}${i}.`);
      }
    }
  };

  for (const [root, children] of rootsOf(before)) {
    recordBefore(children, root, '');
  }

  const visit = (
    nodes: readonly Descendant[],
    root: RootKey,
    ancestors: readonly Element[],
    parentBefore: Element | undefined,
    prefix: string
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      if (beforeRefs.has(node)) continue;
      if (isTxt(node)) {
        const parentType = ancestors[0] ? typeOf(ancestors[0]) : null;

        if (!parentType) continue;
        const ctx = toCompiledTargetContext(parentType, {
          ancestors: ancestors.slice(1),
          root,
        });

        for (const [k, v] of Object.entries(node)) {
          if (k === 'text') continue;
          if (propAllowed(schema, 'text', k, v, ctx, accepts)) continue;
          const expected = canonicalJsonKey(v);
          const inherited = Boolean(
            parentBefore?.children.some(
              (c) =>
                isTxt(c) &&
                Object.hasOwn(c, k) &&
                canonicalJsonKey(
                  (c as unknown as Record<string, unknown>)[k]
                ) === expected
            )
          );

          if (!inherited) checkProp(schema, 'text', k, v, ctx, root, accepts);
        }
        continue;
      }

      const type = typeOf(node);

      if (!type || !schema.elements.byType.has(type)) continue;
      const ctx = toCompiledTargetContext(type, { ancestors, root });
      const { id } = node as { id?: unknown };
      const matchedBefore =
        (typeof id === 'string' ? beforeById.get(id)?.element : undefined) ??
        beforeByPath.get(`${root}:${prefix}${i}`);

      for (const [k, v] of Object.entries(node)) {
        if (isReservedKey(schema, 'element', k, type)) continue;
        if (propAllowed(schema, 'element', k, v, ctx, accepts)) continue;
        const rec = matchedBefore as Record<string, unknown> | undefined;

        if (
          rec &&
          Object.hasOwn(rec, k) &&
          canonicalJsonKey(rec[k]) === canonicalJsonKey(v)
        ) {
          continue;
        }
        checkProp(schema, 'element', k, v, ctx, root, accepts);
      }
      visit(
        node.children,
        root,
        [node, ...ancestors],
        matchedBefore,
        `${prefix}${i}.`
      );
    }
  };

  for (const [root, children] of rootsOf(after)) {
    visit(children, root, [], undefined, '');
  }
};

/**
 * Enforces closed local writes and opaque atomic unknown elements when a
 * declared schema runs under `unknown: 'preserve'`, as well as authoritative
 * closed-to-server-schema peer admission (`sync-admit`).
 *
 * @internal
 */
export const assertLocalPreserveUnknownChange = (
  schema: CompiledEditorSchema | null | undefined,
  input: Readonly<{
    acceptsPropertyValue: AcceptsValueFn;
    after: EditorDocumentValue;
    before: EditorDocumentValue;
    change: DocumentChange;
    internalSync?: boolean;
    origin?: string;
    replace: boolean;
    tags: ReadonlySet<string> | readonly string[];
  }>
): void => {
  if (!schema || !schema.closedLocalWrites) return;
  if (input.internalSync || (!input.replace && input.change.empty)) return;

  const hasTag = (tag: string) =>
    Array.isArray(input.tags)
      ? input.tags.includes(tag)
      : (input.tags as ReadonlySet<string>).has(tag);

  const isSyncAdmit = hasTag('sync-admit');

  if (hasTag('collaboration') && !hasTag('sync-admit')) {
    return;
  }
  if (
    !isSyncAdmit &&
    (hasTag('history-restore') ||
      input.origin === 'history-undo' ||
      input.origin === 'history-redo')
  ) {
    const beforeUndoScan = scanDoc(schema, input.before, false);
    const afterUndoScan = scanDoc(schema, input.after, false);

    for (const [sig, beforeCount] of beforeUndoScan.childRootCounts) {
      if ((afterUndoScan.childRootCounts.get(sig) ?? 0) < beforeCount) {
        throw createEditorSchemaValidationError(
          'unknown-element',
          'Cannot locally delete an unknown element carrying childRoots before refreshing.',
          { path: [], root: 'main' }
        );
      }
    }

    return;
  }

  // Law 5: No local writes to undeclared record sets; strict plain-set validation.
  for (const setName of [
    ...getInternalDocumentChangeRecords(input.change).keys(),
    ...getV4RecordSteps(input.change).map((s) => s.recordSet),
  ]) {
    if (!isInternalRecordSet(setName) && !schema.recordSets.has(setName)) {
      deny(
        'invalid-document',
        `Local write to undeclared record set "${setName}"`
      );
    }
  }

  const beforeRecords = getValueRecords(input.before);
  const afterRecords = getValueRecords(input.after);

  for (const setName of new Set([
    ...Object.keys(beforeRecords),
    ...Object.keys(afterRecords),
  ])) {
    if (isInternalRecordSet(setName)) continue;
    const beforeVer = getRecordSetVersion(beforeRecords, setName);
    const afterVer = getRecordSetVersion(afterRecords, setName);
    const spec = schema.recordSets.get(setName);

    if (!spec) {
      for (const id of new Set([
        ...(beforeVer ? recordSetIds(beforeVer) : []),
        ...(afterVer ? recordSetIds(afterVer) : []),
      ])) {
        if (
          canonicalJsonKey((beforeVer && readRecord(beforeVer, id)) ?? null) !==
          canonicalJsonKey((afterVer && readRecord(afterVer, id)) ?? null)
        ) {
          deny(
            'invalid-document',
            `Local write to undeclared record set "${setName}"`
          );
        }
      }
      continue;
    }

    if (
      !isNonPlainRecordSet(setName, spec) &&
      (spec.fields !== undefined || spec.mixins !== undefined) &&
      afterVer
    ) {
      for (const id of recordSetIds(afterVer)) {
        const rec = readRecord(afterVer, id);

        if (!rec) continue;
        const prev = beforeVer ? readRecord(beforeVer, id) : undefined;

        if (
          prev !== undefined &&
          canonicalJsonKey(prev) === canonicalJsonKey(rec)
        ) {
          continue;
        }
        try {
          validateRecordAgainstSet(spec, setName, id, rec);
        } catch (error) {
          throw createEditorSchemaValidationError(
            'invalid-document',
            error instanceof Error ? error.message : String(error),
            { path: [], root: 'main' }
          );
        }
      }
    }
  }

  const v4Steps = getV4Steps(input.change);
  const needStructural =
    (v4Steps === null || input.replace) &&
    (!jsonEqual(input.before.children, input.after.children) ||
      !jsonEqual(input.before.roots ?? {}, input.after.roots ?? {}));
  const needBeforeIndex =
    (v4Steps !== null && !input.replace) || needStructural;
  const beforeScan = scanDoc(schema, input.before, needBeforeIndex);
  const afterScan = scanDoc(
    schema,
    input.after,
    v4Steps !== null && !input.replace
  );

  // Law 3: No local creation, deletion, or mutation of undeclared roots.
  const beforeRoots = input.before.roots ?? {};
  const afterRoots = input.after.roots ?? {};

  for (const root of new Set([
    ...Object.keys(beforeRoots),
    ...Object.keys(afterRoots),
  ])) {
    const inBefore = Object.hasOwn(beforeRoots, root);
    const inAfter = Object.hasOwn(afterRoots, root);

    if (resolveCompiledSchemaRoot(schema, root) !== undefined) continue;
    if (
      (inAfter && afterScan.ownedRoots.has(root)) ||
      (inBefore && beforeScan.ownedRoots.has(root))
    ) {
      continue;
    }
    if (inBefore && inAfter) {
      if (
        canonicalJsonKey(readDocumentRootChildren(input.before, root)) ===
        canonicalJsonKey(readDocumentRootChildren(input.after, root))
      ) {
        continue;
      }
      deny('invalid-root', `Local mutation of undeclared root "${root}"`, root);
    }
    deny(
      'invalid-root',
      `Local ${inAfter ? 'creation' : 'deletion'} of undeclared root "${root}"`,
      root
    );
  }

  // Law 1 & Law 2: Unknown elements are opaque atomic units; childRoots locked.
  for (const [sig, afterCount] of afterScan.allCounts) {
    if (afterCount > (beforeScan.allCounts.get(sig) ?? 0)) {
      deny(
        'unknown-element',
        'Local creation or interior edit of an unknown element'
      );
    }
  }
  for (const [sig, beforeCount] of beforeScan.childRootCounts) {
    if ((afterScan.childRootCounts.get(sig) ?? 0) < beforeCount) {
      throw createEditorSchemaValidationError(
        'unknown-element',
        'Cannot locally delete an unknown element carrying childRoots before refreshing.',
        { path: [], root: 'main' }
      );
    }
  }

  // Law 4: Closed local property writes on known elements and text nodes.
  if (v4Steps !== null && !input.replace) {
    assertV4StepsClosed(
      schema,
      beforeScan.byId,
      afterScan.byId,
      v4Steps,
      input.acceptsPropertyValue
    );
  } else if (needStructural) {
    assertStructuralLocalPropsClosed(
      schema,
      input.before,
      input.after,
      beforeScan.byId,
      input.acceptsPropertyValue
    );
  }
};
