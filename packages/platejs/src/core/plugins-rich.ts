import {
  assertSafeObjectKey,
  cloneValue,
  getOwn,
  isSafeObjectKey,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  sameValue,
} from './clone';
import {
  getDocRootNodes,
  isMeaningfulDocStep,
  mapDirtyTargetsAcrossStep,
  nextSiblingPath,
  type PluginCorrectionEntry,
  findRootOwner,
} from './commit-pipeline';
import { extractExcludedContentTypes } from './content-expression';
import {
  getPluginLineage,
  HANDLE_META,
  unwrapBaseHandle,
} from './define-plugin';
import { editOnly } from './edit-only';
import type { Editor } from './editor-types';
import { injectedAnchors } from './injected-anchor';
import { collectNodeText, fitNodesToParent } from './node-query';
import {
  asArr,
  asObject,
  asString,
  isFunction,
  isNumber,
  isObj,
  isString,
  nonEmptyString,
} from './plugin-utils';
import {
  type AnyPluginHandle,
  type CompiledKit,
  type CompiledPluginEntry,
  type DOMElementSpecHint,
  type DOMLeafSpecHint,
  type PluginSpec,
  registerFormatCodecs,
} from './plugins';
import type { CodecEntry } from './ports';
import { joinCls } from './render-spec';
import { createDefaultChildForElement, isInline } from './repair';
import {
  type CompiledSchema,
  contentExpression,
  contentLimit,
  contentPrefix,
  contentToken,
  EditorSchemaValidationError,
  findElement,
  type NodeSchema,
} from './schema';
import { formatSchema, targetResolvers } from './schema-targets';
import {
  gridPaths,
  TABLE_BOUNDARY_TYPES,
  TABLE_CELL_TYPES,
} from './selected-cells';
import { resolveSelectionRoot, trySelectionRoot } from './selection-root';
import {
  registerRichKitCompiler,
  registerRichRuntimeHelpers,
  type RichKitCompiler,
} from './service-registry';
import { allocateElementId } from './session';
import { advanceTarget } from './step-mapping';
import { normalizeRoot } from './step-validate';
import { getNodeAtDoc } from './steps';
import { getTxDraft } from './tx';
import {
  assertOpen,
  createRoot,
  deleteRoot,
  getDefaultBlockType,
  getNode,
  setNodeProps,
} from './tx-operations';
import type { Transaction, TxDraft } from './tx-types';
import { readRootSafe, visitAllRootRefs } from './tx-utils';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type Step,
} from './types';
import { resolveLocationPath } from './verbs/nodes';
import { setSelection } from './verbs/selection';
import { coalesceAdjacentLeaves, copyWithRoots } from './verbs/text';

function failType(msg: string): never {
  throw new TypeError(msg);
}
function failErr(msg: string): never {
  throw new Error(msg);
}

const parentOf = (h: AnyPluginHandle): AnyPluginHandle | undefined => {
  const p = HANDLE_META.get(h)?.parent;
  return p && unwrapBaseHandle(p);
};

function mergeSiblingHandles(
  existing: AnyPluginHandle,
  incoming: AnyPluginHandle
): AnyPluginHandle {
  if (incoming === existing) return existing;
  const base = unwrapBaseHandle(existing);
  let walk = unwrapBaseHandle(incoming);
  const ancestors = new Set<AnyPluginHandle>();
  for (let anc: AnyPluginHandle | undefined = base; anc; anc = parentOf(anc)) {
    if (anc === walk) return existing;
    ancestors.add(anc);
  }
  const replay: unknown[] = [];
  while (!ancestors.has(walk)) {
    const step = HANDLE_META.get(walk);
    if (!step?.parent) break;
    replay.push(step.extension);
    walk = unwrapBaseHandle(step.parent);
  }
  if (walk === base || !replay.length) return incoming;
  let merged: AnyPluginHandle = existing;
  for (let i = replay.length - 1; i >= 0; i -= 1) {
    merged = merged.extend(replay[i] as any);
  }
  return merged;
}

function extractContentRuleMeta(raw: unknown): Partial<NodeSchema> {
  if (isString(raw)) return { content: raw };
  if (!isObj(raw)) return {};
  if (Array.isArray(raw.prefix) && raw.prefix.length) {
    const prefix = contentPrefix(raw.prefix);
    const rest = extractContentRuleMeta(raw.remainder);
    return prefix.length ? { ...rest, contentPrefix: prefix } : rest;
  }
  const allowed = asObject(raw.allowed) ?? raw;
  let content = contentExpression(allowed);
  let excludedChildren: string[] | undefined;
  if (Array.isArray(allowed.rules)) {
    if (allowed.kind === 'all') {
      const pos = allowed.rules.filter((r) => isObj(r) && r.kind !== 'not');
      if (pos.length === 1) ({ content } = extractContentRuleMeta(pos[0]));
      const ex = extractExcludedContentTypes(allowed);
      if (ex.size) excludedChildren = [...ex];
    } else if (allowed.kind === 'any') {
      const tokens = allowed.rules
        .map((r) => (isObj(r) ? contentToken(r) : undefined))
        .filter(isString);
      if (tokens.length) content = tokens.join(' | ');
    }
  }
  return {
    content,
    contentMax: contentLimit(raw.max),
    contentMin: contentLimit(raw.min),
    defaultChild: asString(asObject(raw.default)?.type),
    excludedChildren,
  };
}

function extractSchemaNodeDef(
  spec: Pick<PluginSpec<string>, 'key' | 'node'>,
  rawSchema: Record<string, unknown> | null
): NodeSchema | null {
  const el = asObject(rawSchema?.element);
  const { node } = spec;
  if (!node && !el) return null;
  const result: Record<string, unknown> = { ...node };
  for (const [k, v] of Object.entries(extractContentRuleMeta(el?.content))) {
    if (v !== undefined && result[k] == null) result[k] = v;
  }
  const roots = rawSchema?.contentRoots;
  const groups =
    node?.groups ??
    (Array.isArray(el?.groups) ? el.groups.filter(isString) : undefined);
  const set = (k: string, v: unknown) => {
    if (v !== undefined) result[k] = v;
  };
  const flag = (k: string, cond: boolean) => {
    if (cond) result[k] = true;
  };
  set(
    'blockContent',
    typeof el?.blockContent === 'boolean' ? el.blockContent : node?.blockContent
  );
  set(
    'contentRoots',
    Array.isArray(roots)
      ? Object.fromEntries(
          roots.filter((r) => isString(r?.slot)).map((r) => [r.slot, r])
        )
      : (asObject(el?.contentRoots) ?? node?.contentRoots)
  );
  set('group', node?.group ?? asString(el?.group));
  set('groups', groups?.length ? groups : undefined);
  set('slice', asObject(el?.slice) ?? node?.slice);
  set('structure', asObject(el?.structure) ?? node?.structure);
  set(
    'selectable',
    typeof el?.selectable === 'boolean' ? el.selectable : undefined
  );
  const ev = el?.void;
  flag(
    'inline',
    node?.inline === true ||
      el?.inline === true ||
      ev === 'inline' ||
      ev === 'markable-inline' ||
      el?.kind === 'inline'
  );
  flag('isolating', el?.isolating === true);
  flag('markableVoid', ev === 'markable-inline');
  flag('object', node?.object === true || el?.object === true);
  flag('readOnly', el?.readOnly === true);
  flag(
    'void',
    node?.void === true || ev === true || isString(ev) || el?.kind === 'void'
  );
  const elProps = asObject(el?.properties);
  const scProps = asObject(rawSchema?.properties);
  if (elProps || scProps) {
    result.properties = {
      ...node?.properties,
      ...(scProps &&
        Object.fromEntries(
          Object.entries(scProps).filter(([, v]) => !isObj(v) || !v.placement)
        )),
      ...elProps,
    };
  }
  result.type = asString(el?.type) ?? node?.type ?? spec.key;
  return result as unknown as NodeSchema;
}

function normalizeSchemaPropertiesList(
  rawProps: unknown,
  explicitPlacement = false
): readonly unknown[] | undefined {
  if (!explicitPlacement && Array.isArray(rawProps)) return rawProps;
  if (!isObj(rawProps)) return undefined;
  const list: unknown[] = [];
  for (const [propKey, desc] of Object.entries(rawProps)) {
    if (!isObj(desc) || (explicitPlacement && !desc.placement)) continue;
    list.push(
      desc.placement === 'element' || desc.placement === 'text'
        ? isString(desc.key) && desc.key.length
          ? desc
          : { ...desc, key: propKey }
        : { key: propKey, placement: 'element', value: desc }
    );
  }
  return list.length ? list : undefined;
}

const richKitCompiler: RichKitCompiler = {
  createSession: (
    seen: Map<string, CompiledPluginEntry>,
    mergedSchemaDraft: Record<string, unknown>,
    schemaDefs: NodeSchema[],
    nodeTypeOwners: Map<string, string>,
    codecs: Map<string, Map<string, CodecEntry>>,
    setHasMergedSchemaConfig: () => void
  ) => {
    const overrides = new Map<string, string>();
    const checkDescriptor = (source: unknown, kind: string) => {
      if (!isObj(source) || !isString(source.key)) return;
      const entry = seen.get(source.key);
      if (!entry) {
        if (source.key !== 'paragraph') {
          failErr(`Schema ${kind} missing plugin "${source.key}".`);
        }
        return;
      }
      const handle = isObj(source.handle) ? source.handle : source;
      if (
        'spec' in handle &&
        getPluginLineage(handle as any) !== getPluginLineage(entry.handle)
      ) {
        failErr(`Schema ${kind} family mismatch "${source.key}".`);
      }
    };
    for (const override of asArr(mergedSchemaDraft.overrides)) {
      const args = asObject(override)?.args;
      if (!Array.isArray(args)) continue;
      const [source, patch] = args;
      checkDescriptor(source, 'override');
      const elType = asObject(asObject(patch)?.element)?.type;
      if (isString(elType)) overrides.set(source.key, elType);
    }
    const lowerTarget = (target: unknown) =>
      isObj(target)
        ? (targetResolvers.get(target)?.((source) => {
            checkDescriptor(source, 'relationship');
            return isObj(source) && isString(source.key)
              ? overrides.get(source.key)
              : undefined;
          }) ?? target)
        : target;
    if (isObj(mergedSchemaDraft.root)) {
      mergedSchemaDraft.root = {
        ...mergedSchemaDraft.root,
        allowed: lowerTarget(mergedSchemaDraft.root.allowed),
      };
    }
    if (mergedSchemaDraft.properties !== undefined) {
      mergedSchemaDraft.properties = normalizeSchemaPropertiesList(
        mergedSchemaDraft.properties
      );
    }
    const resolveType = (key: string, fallbackSpec?: any) => {
      const target = seen.get(key)?.handle.spec ?? fallbackSpec;
      return (
        overrides.get(key) ??
        asObject(asObject(target?.schema)?.element)?.type ??
        target?.node?.type ??
        key
      );
    };
    const evaluateRawSpecSchema = (
      spec: PluginSpec<any, any, any, any, any, any>,
      opts?: Readonly<Record<string, unknown>>
    ): Record<string, unknown> | null => {
      if (!isFunction(spec.schema)) return asObject(spec.schema) ?? null;
      try {
        const baseInit = isFunction(spec.initialState)
          ? spec.initialState()
          : asObject(spec.initialState);
        return (
          asObject(
            (spec.schema as (ctx: Record<string, unknown>) => unknown)({
              initialState: { ...baseInit, ...asObject(opts?.initialState) },
              name: spec.key,
              options: opts ?? {},
              plugins: {
                blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
                inlineContent: () => ({ allowed: { kind: 'inline' } }),
                options: (key: string) => seen.get(key)?.options,
                targetType: (key: string) => {
                  const inst = seen.get(key);
                  return (
                    inst &&
                    (overrides.get(key) ??
                      inst.handle.spec.node?.type ??
                      inst.key)
                  );
                },
              },
              targetElementTypes: (Array.isArray(opts?.targetPlugins)
                ? opts.targetPlugins
                : (spec.targetPlugins ?? [])
              ).map((p) => (isString(p) ? p : resolveType(p.key, p.spec))),
            })
          ) ?? null
        );
      } catch (error) {
        if (error instanceof EditorSchemaValidationError) throw error;
        return null;
      }
    };

    const owners = new Map<string, string>();
    const claimOwner = (id: string, pluginKey: string, label: string) => {
      const prev = owners.get(id);
      if (prev) {
        failErr(`Duplicate ${label} from "${prev}" and "${pluginKey}".`);
      }
      owners.set(id, pluginKey);
    };
    const recordSets: Record<string, unknown> = Object.create(null);

    return {
      finalize: () => {
        if (Array.isArray(mergedSchemaDraft.properties)) {
          mergedSchemaDraft.properties = mergedSchemaDraft.properties.map(
            (prop) =>
              prop?.target
                ? { ...prop, target: lowerTarget(prop.target) }
                : prop
          );
        }
        if (Object.keys(recordSets).length) {
          mergedSchemaDraft.records = {
            ...recordSets,
            ...asObject(mergedSchemaDraft.records),
          };
          setHasMergedSchemaConfig();
        }
      },
      processEntry: (entry: CompiledPluginEntry) => {
        const { spec } = entry.handle;
        const { key: pluginKey, options: opts } = entry;
        const rawDocSchema = evaluateRawSpecSchema(spec, opts);
        if (rawDocSchema) {
          Object.assign(entry, { schemaDeclaration: rawDocSchema });
        }
        let schemaNode = extractSchemaNodeDef(spec, rawDocSchema);
        const rename = overrides.get(pluginKey);
        if (schemaNode && rename) schemaNode = { ...schemaNode, type: rename };
        if (rawDocSchema) {
          if (isObj(rawDocSchema.records)) {
            for (const [name, set] of Object.entries(rawDocSchema.records)) {
              if (Object.hasOwn(recordSets, name)) {
                failErr(`Duplicate record set "${name}".`);
              }
              recordSets[name] = set;
            }
          }
          if (isObj(rawDocSchema.roots)) {
            for (const name of Object.keys(rawDocSchema.roots)) {
              if (!name || name === 'main') failErr('Invalid named root.');
              claimOwner(`root:${name}`, pluginKey, `named root "${name}"`);
            }
            mergedSchemaDraft.roots = {
              ...asObject(mergedSchemaDraft.roots),
              ...rawDocSchema.roots,
            };
            setHasMergedSchemaConfig();
          }
          if (isObj(rawDocSchema.elements)) {
            for (const [elType, rawEl] of Object.entries(
              rawDocSchema.elements
            )) {
              if (!isObj(rawEl) || nodeTypeOwners.has(elType)) continue;
              const def = extractSchemaNodeDef(
                { key: elType },
                { element: { ...rawEl, type: elType } }
              );
              if (def) {
                nodeTypeOwners.set(elType, pluginKey);
                schemaDefs.push(def);
              }
            }
          }
          for (const patch of asArr(rawDocSchema.overrides)) {
            const p = asObject(patch);
            if (p?.kind === 'element' && p.type && p.type !== p.source) {
              failType(`Cannot rename plugin element ${String(p.source)}`);
            }
          }
          if (!schemaNode && isObj(rawDocSchema.mark)) {
            const rawMark = rawDocSchema.mark;
            mergedSchemaDraft.properties = [
              ...asArr(mergedSchemaDraft.properties),
              {
                key: asString(rawMark.key) || pluginKey,
                lifecycle: {
                  inclusive: rawMark.inclusive !== false,
                  split: asString(rawMark.split) ?? 'preserve',
                  typeChange:
                    asString(rawMark.typeChange) ?? 'preserve-if-allowed',
                },
                placement: 'text',
                value:
                  asObject(rawMark.property) ??
                  (rawMark.kind ? rawMark : { kind: 'boolean' }),
              },
            ];
            setHasMergedSchemaConfig();
          }
          const nextProps = normalizeSchemaPropertiesList(
            rawDocSchema.properties,
            Boolean(schemaNode)
          );
          if (nextProps) {
            for (const prop of nextProps) {
              if (
                isObj(prop) &&
                prop.placement === 'element' &&
                isString(prop.key)
              ) {
                claimOwner(
                  `prop:${prop.key}:${JSON.stringify(prop.target)}`,
                  pluginKey,
                  'element property'
                );
              }
            }
            mergedSchemaDraft.properties = [
              ...nextProps,
              ...asArr(mergedSchemaDraft.properties),
            ];
            setHasMergedSchemaConfig();
          }
          for (const field of ['id', 'version', 'unknown', 'root'] as const) {
            const value = rawDocSchema[field];
            if (
              mergedSchemaDraft[field] === undefined &&
              value !== undefined &&
              (field !== 'id' || isString(value)) &&
              (field !== 'version' || typeof value === 'number')
            ) {
              mergedSchemaDraft[field] = value;
              setHasMergedSchemaConfig();
            }
          }
        }
        return { rawDocSchema, schemaNode };
      },
      processFormats: (
        entry: CompiledPluginEntry,
        schemaNode: NodeSchema | null,
        rawDocSchema: Record<string, unknown> | null,
        nodeType: string,
        isLeafPlugin: boolean
      ) => {
        const { spec } = entry.handle;
        const { key: pluginKey, options: opts } = entry;
        const rawFmt = opts.formats ?? spec.formats;
        let formats: Record<string, unknown> | null = null;
        if (isFunction(rawFmt)) {
          try {
            formats =
              asObject(
                (rawFmt as (c: Record<string, unknown>) => unknown)({
                  defineFormats: (f: unknown, fmts?: unknown) =>
                    fmts === undefined ? f : { formats: fmts, target: f },
                  options: opts,
                  schema: formatSchema(
                    schemaNode || spec.node ? nodeType : undefined,
                    rawDocSchema?.properties ?? schemaNode?.properties,
                    Boolean(rawDocSchema?.element)
                  ),
                })
              ) ?? null;
          } catch {
            formats = null;
          }
          if (!formats) {
            failType(
              `Plate plugin "${pluginKey}" formats must be a semantic mapping object.`
            );
          }
        } else if (isObj(rawFmt)) {
          formats = rawFmt;
        }
        const html = asObject(formats?.html);
        if (html?.scope === 'document') {
          failType(
            'formats must be declared with the context-bound `defineFormats(...)` helper'
          );
        }
        if (formats) {
          if (isFunction(rawFmt)) {
            Object.assign(entry, { formatDeclaration: formats });
          }
          if (Array.isArray(html?.match) && !html.match.length) {
            failType('HTML rule match must be a non-empty array.');
          }
          registerFormatCodecs(
            codecs,
            formats,
            isLeafPlugin ? pluginKey : nodeType,
            isLeafPlugin
          );
        }
      },
    };
  },
  mergeSiblingHandles,
};

type ScopedPath = [path: Path, root: string | undefined];
type DirtyTarget = [path: Path, root: string | undefined, subtree: boolean];

function collectDirtyTargetsFromSteps(
  steps: readonly Step[],
  startIndex: number,
  endIndex: number,
  forCorrections: boolean
): DirtyTarget[] {
  const dirty: DirtyTarget[] = [];
  const add = (path: Path, root: string | undefined, subtree = false) =>
    dirty.push([path, root, subtree]);
  const addNeighbors = (
    idx: number,
    right: number,
    root: string | undefined
  ) => {
    if (idx > 0) add([idx - 1], root);
    add([right], root);
  };
  for (let i = startIndex; i < endIndex; i++) {
    const s = steps[i];
    if (forCorrections && !isMeaningfulDocStep(s)) continue;
    if (forCorrections && s.kind === 'moveNode') {
      if (s.from.length > 1) add(s.from.slice(0, -1), s.fromRoot);
      else if (s.from.length === 1) {
        addNeighbors(s.from[0], s.from[0] + 1, s.fromRoot);
      }
    }
    const movedSub = mapDirtyTargetsAcrossStep(dirty, s);
    switch (s.kind) {
      case 'spliceText':
      case 'setLeafMarks': {
        if (forCorrections) add(s.path, s.root);
        break;
      }
      case 'setProps': {
        add(
          s.path,
          s.root,
          forCorrections && !sameValue(s.prev.type, s.next.type)
        );
        break;
      }
      case 'spliceChildren': {
        if (forCorrections) {
          if (s.path.length) add(s.path, s.root);
          else if (s.removed.length || s.insert.length) {
            addNeighbors(s.index, s.index + s.insert.length, s.root);
          }
        }
        for (let j = 0; j < s.insert.length; j++) {
          add([...s.path, s.index + j], s.root, true);
        }
        break;
      }
      case 'splitNode': {
        if (forCorrections) add(s.path, s.root);
        add(
          nextSiblingPath(s.path),
          s.root,
          forCorrections && Boolean(s.props && 'type' in s.props)
        );
        break;
      }
      case 'joinNodes': {
        if (forCorrections) {
          add(
            [...s.path.slice(0, -1), Math.max(0, (s.path.at(-1) ?? 1) - 1)],
            s.root,
            true
          );
        }
        break;
      }
      case 'moveNode': {
        const movedParent =
          forCorrections &&
          (s.fromRoot !== s.toRoot ||
            !pathEquals(s.from.slice(0, -1), s.to.slice(0, -1)));
        if (forCorrections || s.fromRoot !== s.toRoot || movedSub) {
          add(s.to, s.toRoot, forCorrections ? movedSub || movedParent : true);
          if (forCorrections && s.to.length === 1) {
            addNeighbors(s.to[0], s.to[0] + 1, s.toRoot);
          }
        }
        break;
      }
      case 'rootOp': {
        if (s.op === 'create') add([], s.root, true);
        break;
      }
      default: {
        break;
      }
    }
  }
  return dirty;
}

function validateStepsSchemaPropsRich(
  steps: readonly Step[],
  afterValue: DocumentValue,
  schema: CompiledSchema,
  report?: (property: string) => void
): boolean {
  if (!schema.hasPropertyValidators || !schema.validateNodeProps) return true;
  const validator = schema.validateNodeProps;
  const seen = new Set<ElementNode>();
  const invalid = (node: ElementNode) =>
    seen.has(node)
      ? null
      : (seen.add(node), validator(node, report) ? null : node);
  for (const [path, root, subtree] of collectDirtyTargetsFromSteps(
    steps,
    0,
    steps.length,
    false
  )) {
    if (!path.length) {
      if (findElement(getDocRootNodes(afterValue, root), invalid)) return false;
    } else {
      const node = getNodeAtDoc(afterValue, path, root);
      if (
        isElementNode(node) &&
        (invalid(node) || (subtree && findElement(node.children, invalid)))
      ) {
        return false;
      }
    }
  }
  return true;
}

const dirtyPathKey = (root: string | undefined, path: Path) =>
  `${root ?? ''}:${path.join(',')}`;

function buildCorrectionQueue(
  docValue: DocumentValue,
  targets: readonly DirtyTarget[],
  limit: number
): Array<ScopedPath | null> {
  const queue: Array<ScopedPath | null> = [];
  const queued = new Set<string>();
  const enqueue = (path: Path, root: string | undefined) => {
    if (queue.length >= limit || !path.length) return;
    const key = dirtyPathKey(root, path);
    if (!queued.has(key)) {
      queued.add(key);
      queue.push([path, root]);
    }
  };
  const walk = (node: Descendant, path: Path, root: string | undefined) => {
    if (queue.length >= limit) return;
    enqueue(path, root);
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length && queue.length < limit; i++) {
        walk(node.children[i], [...path, i], root);
      }
    }
  };
  for (const [path, root, subtree] of targets) {
    if (queue.length >= limit) break;
    if (!path.length) {
      if (subtree) {
        const list = getDocRootNodes(docValue, root);
        for (let i = 0; i < list.length && queue.length < limit; i++) {
          walk(list[i], [i], root);
        }
      }
      continue;
    }
    for (let len = 1; len < path.length; len++) {
      enqueue(path.slice(0, len), root);
    }
    const node = getNodeAtDoc(docValue, path, root);
    if (node) {
      if (subtree) walk(node, path, root);
      else enqueue(path, root);
    }
  }
  return queue;
}

function runPluginCorrectionsRich(
  runner: TxDraft,
  editor: Editor,
  corrections: readonly PluginCorrectionEntry[],
  forceFullRepair = false
): void {
  const allSteps = runner.recordedSteps;
  const hasMeaningful = (from: number) => {
    for (let i = from; i < allSteps.length; i++) {
      if (isMeaningfulDocStep(allSteps[i])) return true;
    }
    return false;
  };
  if (!corrections.length || (!forceFullRepair && !hasMeaningful(0))) return;
  const MAX_VISITS = 4096;
  let dirtyStepStart = 0;
  for (let pass = 0; pass < 32; pass++) {
    const stepsBeforePass = allSteps.length;
    const dirtyTargets: DirtyTarget[] =
      pass === 0 && forceFullRepair
        ? [
            [[], undefined, true],
            ...Object.keys(runner.curValue.roots ?? {}).map(
              (r): DirtyTarget => [[], r, true]
            ),
          ]
        : collectDirtyTargetsFromSteps(
            allSteps,
            dirtyStepStart,
            stepsBeforePass,
            true
          );
    dirtyStepStart = stepsBeforePass;
    for (const entry of corrections) {
      const stepsBeforeEntry = allSteps.length;
      if (entry.correct && dirtyTargets.length) {
        const queue = buildCorrectionQueue(
          runner.curValue,
          dirtyTargets,
          MAX_VISITS
        );
        const visited: ScopedPath[] = [];
        const visitedKeys = new Set<string>();
        let stepCursor = allSteps.length;
        for (
          let qIdx = 0, visits = 0;
          qIdx < queue.length && visits < MAX_VISITS;
          qIdx++
        ) {
          if (allSteps.length > stepCursor) {
            for (let sIdx = stepCursor; sIdx < allSteps.length; sIdx++) {
              const st = allSteps[sIdx];
              for (let v = visited.length - 1; v >= 0; v--) {
                if (!advanceTarget(visited[v], st)) visited.splice(v, 1);
              }
              for (let r = qIdx; r < queue.length; r++) {
                const item = queue[r];
                if (item && !advanceTarget(item, st)) queue[r] = null;
              }
              if (st.kind === 'splitNode') {
                queue.push([nextSiblingPath(st.path), st.root]);
              } else if (st.kind === 'spliceChildren') {
                for (let j = 0; j < st.insert.length; j++) {
                  queue.push([[...st.path, st.index + j], st.root]);
                }
              }
            }
            visitedKeys.clear();
            for (const [vp, vr] of visited) {
              visitedKeys.add(dirtyPathKey(vr, vp));
            }
            stepCursor = allSteps.length;
          }
          const curItem = queue[qIdx];
          if (!curItem) continue;
          const [curPath, curRoot] = curItem;
          const curKey = dirtyPathKey(curRoot, curPath);
          if (visitedKeys.has(curKey)) continue;
          const liveNode = getNodeAtDoc(runner.curValue, curPath, curRoot);
          if (!liveNode) continue;
          visitedKeys.add(curKey);
          visited.push(curItem);
          visits += 1;
          entry.correct({
            editor,
            entry: [liveNode, curPath],
            node: liveNode,
            path: curPath,
            ...(curRoot !== undefined ? { root: curRoot } : {}),
            tx: runner.txHandle,
          });
        }
      }
      entry.normalize?.({ editor, tx: runner.txHandle });
      if (allSteps.length > stepsBeforeEntry && dirtyTargets.length) {
        for (let sIdx = stepsBeforeEntry; sIdx < allSteps.length; sIdx++) {
          const st = allSteps[sIdx];
          if (
            isMeaningfulDocStep(st) &&
            mapDirtyTargetsAcrossStep(dirtyTargets, st) &&
            st.kind === 'moveNode'
          ) {
            dirtyTargets.push([st.to, st.toRoot, true]);
          }
        }
      }
    }
    if (!hasMeaningful(stepsBeforePass)) break;
  }
}

const runSafe = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

function forEachInjectPropRich(
  kit: CompiledKit,
  node: Descendant,
  path: Path,
  isEl: boolean,
  readOnly: boolean | undefined,
  editor: unknown,
  getBaseProps: () => Record<string, unknown>,
  onEntry: (k: string, v: unknown) => void
): void {
  for (const entry of kit.injects) {
    if (
      (readOnly && editOnly(kit.pluginsByKey.get(entry.pluginKey), 'inject')) ||
      (isEl ? entry.inject.isLeaf === true : entry.inject.isElement === true)
    ) {
      continue;
    }
    const targetPlugins =
      entry.targetPlugins ??
      (entry.inject.targetPlugins as readonly string[] | undefined);
    if (
      Array.isArray(targetPlugins) &&
      targetPlugins.length &&
      (!isEl || !targetPlugins.includes((node as ElementNode).type))
    ) {
      continue;
    }
    const cfg = entry.inject.nodeProps as
      | ((ctx: Record<string, unknown>) => unknown)
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly styleKey?: string;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (!cfg) continue;
    const cfgObj = isObj(cfg) ? cfg : null;
    const nk = cfgObj && isString(cfgObj.nodeKey) ? cfgObj.nodeKey : undefined;
    const nodeValue = nk ? (node as Record<string, unknown>)[nk] : undefined;
    if (nk && nodeValue === undefined) continue;
    const baseProps = getBaseProps();
    const roleProps = isEl ? { element: node } : { leaf: node, text: node };
    const ctx: Record<string, unknown> = {
      ...(editor !== undefined && { editor }),
      ...roleProps,
      node,
      nodeProps: { ...baseProps, ...roleProps, node, path },
      nodeValue,
      ...(entry.options && { options: entry.options }),
      path,
      props: baseProps,
      schema: kit.schema,
    };
    const queryFn = cfgObj?.query;
    if (typeof queryFn === 'function' && !runSafe(() => queryFn(ctx))) {
      continue;
    }
    if (cfgObj?.styleKey && nodeValue != null && !cfgObj.transformProps) {
      onEntry('style', { [cfgObj.styleKey]: nodeValue });
    }
    const fn = typeof cfg === 'function' ? cfg : cfgObj?.transformProps;
    const extra = typeof fn === 'function' ? runSafe(() => fn(ctx)) : null;
    if (!isObj(extra) || Array.isArray(extra)) continue;
    for (const [k, v] of Object.entries(extra)) {
      if (
        v == null ||
        (v === false && k !== 'contentEditable' && k !== 'spellCheck') ||
        !isSafeObjectKey(k) ||
        !isSafeObjectKey(k.toLowerCase())
      ) {
        continue;
      }
      if (/^data-editor-(selected|selection-mode)$/i.test(k)) {
        throw new Error(`${k} is reserved by the editor`);
      }
      onEntry(k, v === false ? 'false' : v);
    }
  }
}

function injectPropsRich(
  spec: DOMLeafSpecHint,
  node: Descendant,
  path: Path,
  kit: CompiledKit,
  editor: unknown,
  readOnly: boolean | undefined,
  leafAttr?: (key: string, value: unknown) => boolean
) {
  let attrs: Record<string, string | undefined> | undefined;
  let { className } = spec;
  let style: Record<string, string | number | undefined> | undefined;
  let modified = false;
  forEachInjectPropRich(
    kit,
    node,
    path,
    !leafAttr,
    readOnly,
    editor,
    () => ({
      ...spec.attrs,
      ...attrs,
      ...(className && { className }),
      ...((spec.style || style) && { style: { ...spec.style, ...style } }),
    }),
    (k, v) => {
      if (leafAttr && typeof v === 'function') {
        leafAttr(k, v);
        return;
      }
      if (k === 'className' || k === 'class') {
        if (isString(v) && v) {
          className = leafAttr
            ? joinCls(className ?? '', v)
            : !className || v === className || v.startsWith(`${className} `)
              ? v
              : className.includes(v)
                ? className
                : `${className} ${v}`;
          modified = true;
        }
      } else if (k === 'style') {
        if (isString(v)) {
          attrs ??= { ...spec.attrs };
          attrs.style = attrs.style ? `${attrs.style};${v}` : v;
          modified = true;
        } else if (typeof v === 'object' && !Array.isArray(v)) {
          style ??= { ...spec.style };
          for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
            if (isSafeObjectKey(sk) && (isString(sv) || isNumber(sv))) {
              style[sk] = sv;
              modified = true;
            }
          }
        }
      } else if (v === true || isString(v) || isNumber(v)) {
        if (leafAttr?.(k, v)) return;
        attrs ??= { ...spec.attrs };
        attrs[k] = String(v);
        if (!leafAttr && k === 'id') {
          if (isString(v) && /^[a-zA-Z]\w{0,31}-[\w-]{1,80}$/.test(v)) {
            injectedAnchors.set(attrs, v);
          } else injectedAnchors.delete(attrs);
        }
        modified = true;
      }
    }
  );
  return { attrs, className, style, modified };
}

function applyKitInjectsToSpecRich(
  spec: DOMElementSpecHint,
  el: ElementNode,
  path: Path,
  kit?: CompiledKit,
  editor?: unknown,
  readOnly?: boolean
): DOMElementSpecHint {
  const wrapSlots = kit?.slots.get('wrapNodeChildren');
  if (!kit || (!kit.injects.length && !wrapSlots?.length)) return spec;
  const {
    attrs,
    className,
    style,
    modified: initMod,
  } = injectPropsRich(spec, el, path, kit, editor, readOnly);
  let modified = initMod;
  let wrappers = spec.wrappers ? [...spec.wrappers] : undefined;
  if (wrapSlots?.length && editor !== undefined) {
    for (let i = wrapSlots.length - 1; i >= 0; i -= 1) {
      const slot = wrapSlots[i];
      if (readOnly && editOnly(kit.pluginsByKey.get(slot.pluginKey), 'slots')) {
        continue;
      }
      const comp = slot.component as
        | { readonly domSpec?: (ctx: Record<string, unknown>) => unknown }
        | undefined;
      const domSpecFn = comp?.domSpec;
      const res =
        typeof domSpecFn === 'function'
          ? runSafe(() => domSpecFn({ editor, element: el, path }))
          : null;
      if (Array.isArray(res)) {
        for (const w of res) {
          if (isObj(w) && isString(w.tag)) {
            (wrappers ??= []).push(
              w as unknown as NonNullable<
                DOMElementSpecHint['wrappers']
              >[number]
            );
            modified = true;
          }
        }
      }
    }
  }
  return modified
    ? {
        ...spec,
        ...(attrs !== undefined && { attrs }),
        ...(className !== undefined && { className }),
        ...(style !== undefined && { style }),
        ...(wrappers !== undefined && { wrappers }),
      }
    : spec;
}

const syncProp = (
  dst: Record<string, unknown>,
  src: Record<string, unknown>,
  k: string
) => {
  if (src[k] !== undefined) dst[k] = src[k];
  else delete dst[k];
};

const getListKindRich = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | null => {
  if (/^(?:bulleted|numbered|task)$/.test(String(el.listType))) {
    return el.listType as 'bulleted' | 'numbered' | 'task';
  }
  const s = nonEmptyString(el.listStyleType)?.toLowerCase();
  return !s
    ? null
    : s === 'todo' || s === 'task'
      ? 'task'
      : /^(?:disc|circle|square|bulleted)$/.test(s)
        ? 'bulleted'
        : 'numbered';
};

const getListDepth = (el: Descendant): number =>
  isNumber(el.indent) && el.indent >= 1 ? Math.floor(el.indent) : 1;

function rebaseListRich(
  draft: TxDraft,
  sliceNodes: readonly Descendant[],
  target: Descendant | null | undefined,
  parentPath: Path,
  blockIdx: number,
  root: string | undefined,
  isEmptyBlock: boolean,
  inPrefix: boolean,
  outside = false
): readonly Descendant[] {
  if (!sliceNodes.some((n) => isElementNode(n) && getListKindRich(n))) {
    return sliceNodes;
  }
  const head = sliceNodes[0];
  const prev =
    !outside && blockIdx > 0 && isEmptyBlock
      ? getNode(draft, [...parentPath, blockIdx - 1], root)
      : null;
  const cand = isElementNode(target) && getListKindRich(target) ? target : prev;
  const headKind = isElementNode(head) ? getListKindRich(head) : null;
  const targetEl =
    isElementNode(cand) &&
    isElementNode(head) &&
    headKind &&
    getListKindRich(cand) === headKind &&
    (cand.type !== 'heading' || head.type === 'heading') &&
    !inPrefix
      ? cand
      : null;
  const landDepth = targetEl ? getListDepth(targetEl) : 1;
  const ancs: Array<readonly [number, number]> = [];
  let firstId: string | null | undefined;
  const remapped = new Map<string, string>();
  return sliceNodes.map((n) => {
    const kind = isElementNode(n) ? getListKindRich(n) : null;
    if (!kind) {
      ancs.length = 0;
      return n;
    }
    const src = getListDepth(n);
    while ((ancs.at(-1)?.[1] ?? -1) >= src) ancs.pop();
    const anc = ancs.at(-1);
    const landed = anc ? anc[0] + src - anc[1] : landDepth;
    ancs.push([landed, src]);
    const srcId = nonEmptyString(n.listId) ?? null;
    const joinedHead = firstId === undefined;
    if (joinedHead) firstId = srcId;
    const next: Record<string, unknown> = { ...n, indent: landed };
    if (targetEl && srcId === firstId) {
      syncProp(next, { listId: nonEmptyString(targetEl.listId) }, 'listId');
      syncProp(next, targetEl, 'listLevels');
      if (landed === landDepth && kind === headKind) {
        syncProp(next, targetEl, 'listStyle');
      }
      if (joinedHead && targetEl === target && isEmptyBlock) {
        if (targetEl.listRestart !== undefined) {
          next.listRestart = targetEl.listRestart;
        }
        if (targetEl.listStart !== undefined) {
          next.listStart = targetEl.listStart;
        }
      }
    } else {
      const sk = srcId ?? `__anon_${kind}`;
      const minted = remapped.get(sk) ?? `list_${allocateElementId()}`;
      remapped.set(sk, minted);
      next.listId = minted;
      const delta = landed - src;
      if (delta && isObj(n.listLevels)) {
        const levels: Record<string, unknown> = {};
        for (const [k, rule] of Object.entries(n.listLevels)) {
          const d = Number(k) + delta;
          if (d > 0) {
            levels[d] =
              isObj(rule) && isNumber(rule.restartAfter)
                ? {
                    ...rule,
                    restartAfter: rule.restartAfter
                      ? Math.max(0, rule.restartAfter + delta)
                      : 0,
                  }
                : rule;
          }
        }
        next.listLevels = levels;
      }
    }
    return next as unknown as ElementNode;
  });
}

const EXTRA_SCHEMA_ALIASES: Readonly<Record<string, string>> = {
  a: 'link',
  codeLine: 'code_line codeBlock',
  code_line: 'codeLine codeBlock',
  footnoteReference: 'footnote',
  hr: 'horizontalRule',
  image: 'img',
  img: 'image',
  p: 'paragraph',
  tableCell: 'td th',
  tableHeaderCell: 'th td',
  tableRow: 'tr',
  td: 'tableCell',
  th: 'tableHeaderCell tableCell td',
  tr: 'tableRow',
};
const BUILTIN_RECORD_SETS =
  /*#__PURE__*/
  'authored:suggestions:authored-|ink:ink-copies ink-digitized ink-marks ink-rounds ink-stroke-text:ink:|comments:comments commentAnchors comment-anchors comment-messages comment-threads:|board::board:|database::db:|pagination:shared-state:|pageSettings:shared-state:'.split(
    '|'
  );

function normalizeInitialRecordsRich(
  doc: DocumentValue,
  kit: CompiledKit,
  explicitSchemaConfig?: unknown,
  unknownRecords?: 'omit' | 'reject'
): DocumentValue {
  const { records } = doc;
  const keys = isObj(records) ? Object.keys(records) : [];
  if (!keys.length) return doc;
  const exact = new Set<string>(['shared-state', 'record-meta']);
  const prefixes: string[] = [];
  for (const raw of [kit.schemaConfig, explicitSchemaConfig]) {
    const recs = asObject(raw)?.records;
    if (isObj(recs) && !Array.isArray(recs)) {
      for (const k of Object.keys(recs)) exact.add(k);
    }
  }
  for (const row of BUILTIN_RECORD_SETS) {
    const [plugin, sets, prefix] = row.split(':');
    if (!kit.pluginsByKey.has(plugin)) continue;
    if (sets) for (const k of sets.split(' ')) exact.add(k);
    if (prefix) prefixes.push(prefix);
  }
  if (!unknownRecords && exact.size <= 2 && !prefixes.length) return doc;
  const invalid = keys.filter(
    (n) => !exact.has(n) && !prefixes.some((p) => n.startsWith(p))
  );
  if (!invalid.length) return doc;
  if (unknownRecords !== 'omit') {
    throw new Error(`Undeclared record set "${invalid[0]}" in editor schema.`);
  }
  if (invalid.length === keys.length) {
    const { records: _dropped, ...rest } = doc;
    return rest;
  }
  const kept = { ...(records as Record<string, unknown>) };
  for (const n of invalid) delete kept[n];
  return { ...doc, records: kept as DocumentValue['records'] };
}

function hasNamedSchemaAlias(schema: CompiledSchema, type: string): boolean {
  if (/^h[1-6]$/.test(type)) return Boolean(schema.element('heading'));
  if (
    getOwn(EXTRA_SCHEMA_ALIASES, type)
      ?.split(' ')
      .some((a) => schema.element(a))
  ) {
    return true;
  }
  const alt = type.includes('_')
    ? type.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
    : type.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  return alt !== type && Boolean(schema.element(alt));
}

function validateCommitSchemaStepsRich(
  kit: CompiledKit,
  afterValue: DocumentValue,
  steps: readonly Step[],
  origin: string | undefined,
  isHistoryReplay: boolean,
  isTrustedRemote = false
): Error | null {
  const schemaIdentity = kit.schema.identity();
  const checkNamed =
    schemaIdentity.kind === 'named' &&
    !isTrustedRemote &&
    origin !== 'migrations:load' &&
    !isHistoryReplay;
  const findForbidden = kit.schema.findForbiddenContentRootType;
  const roots = kit.schemaConfig?.roots;
  const undeclaredType = ({ type }: ElementNode) =>
    type === 'paragraph' ||
    type === 'p' ||
    kit.schema.element(type) ||
    hasNamedSchemaAlias(kit.schema, type)
      ? null
      : type;
  for (const step of steps) {
    if (
      findForbidden &&
      roots &&
      step.kind === 'rootOp' &&
      step.op === 'create' &&
      !Object.hasOwn(roots, step.root) &&
      !findRootOwner(afterValue, step.root)
    ) {
      return new Error(`Unowned content root ${step.root}`);
    }
    if (step.kind === 'spliceChildren' && step.insert.length) {
      if (checkNamed) {
        const undeclared = findElement(step.insert, undeclaredType);
        if (undeclared !== null) {
          return new Error(
            `Undeclared element type "${undeclared}" is not permitted in named schema "${schemaIdentity.id}".`
          );
        }
      }
      if (findForbidden && isString(step.root)) {
        const owner = findRootOwner(afterValue, step.root);
        const badType =
          owner &&
          findForbidden(
            owner.ownerType,
            owner.slot,
            step.insert,
            step.path.length
          );
        if (badType) {
          return new EditorSchemaValidationError(
            `Content root "${owner.slot}" of "${owner.ownerType}" cannot contain "${badType}"`
          );
        }
      }
    }
  }
  return null;
}

const pickPolicy = (r: Record<string, unknown>, k: string) => {
  const v = asObject(r.value);
  return (
    r[k] ??
    asObject(r.lifecycle)?.[k] ??
    v?.[k] ??
    asObject(v?.opts)?.[k] ??
    asObject(r.opts)?.[k]
  );
};

function applyCopyPropertyPoliciesRich(
  d: TxDraft,
  list: readonly Descendant[]
): Descendant[] {
  return list.map((node) => {
    if (!isElementNode(node)) return node;
    const copy = { ...node };
    const props = (
      d.activeSchema.element(node.type) as
        | { properties?: Record<string, unknown> }
        | undefined
    )?.properties;
    for (const k of new Set([
      ...Object.keys(props ?? {}),
      ...Object.keys(node),
    ])) {
      if (k === 'type' || k === 'children') continue;
      if (props && Object.hasOwn(props, k)) {
        const rec = asObject(props[k]);
        if (!rec || !isSafeObjectKey(k) || pickPolicy(rec, 'copy') !== 'drop') {
          continue;
        }
        const gen = pickPolicy(rec, 'generate');
        if (isFunction(gen)) copy[k] = gen();
        else delete copy[k];
      } else if (
        d.activeSchema.property({
          key: k,
          placement: 'element',
          type: node.type,
        })?.lifecycle?.copy === 'drop'
      ) {
        delete copy[k];
      }
    }
    copy.children = applyCopyPropertyPoliciesRich(d, node.children);
    return copy;
  });
}

const toFiniteInt = (v: unknown) =>
  isNumber(v) && Number.isFinite(v) ? Math.floor(v) : null;

function extractPlainTextRich(
  nodes: readonly Descendant[],
  isInlineLike: (n: Descendant) => boolean,
  encodeNode?: (
    node: ElementNode,
    parent: ElementNode | null,
    path: readonly number[]
  ) => string | undefined,
  parent: ElementNode | null = null,
  parentPath: readonly number[] = []
): string {
  const lines: string[] = [];
  const counts = new Map<number, number>();
  let buf = '';
  const flush = () => {
    if (buf) {
      lines.push(buf);
      buf = '';
    }
  };
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    const path = [...parentPath, i];
    const encoded = isElementNode(n)
      ? encodeNode?.(n, parent, path)
      : undefined;
    if (isInlineLike(n)) {
      buf +=
        encoded !== undefined
          ? encoded
          : encodeNode && isElementNode(n)
            ? extractPlainTextRich(
                n.children,
                isInlineLike,
                encodeNode,
                n,
                path
              )
            : collectNodeText(n);
      continue;
    }
    flush();
    if (!isElementNode(n)) continue;
    let body =
      encoded !== undefined
        ? encoded
        : extractPlainTextRich(n.children, isInlineLike, encodeNode, n, path);
    if (/^(?:image|file|video|audio|mediaEmbed)$/.test(n.type)) {
      const label = body.trim() || (asString(n.alt ?? n.name) ?? '');
      const url = asString(n.sourceUrl ?? n.url) ?? '';
      body = label && url ? `${label} (${url})` : label || url;
    }
    const listType =
      nonEmptyString(n.listType) ?? nonEmptyString(n.listStyleType);
    if (!listType) {
      counts.clear();
      lines.push(body);
      continue;
    }
    const indent = Math.max(0, toFiniteInt(n.indent) ?? 1);
    for (const d of counts.keys()) if (d > indent) counts.delete(d);
    let marker: string;
    if (
      /^(?:decimal|(?:lower|upper)-(?:alpha|roman)|numbered)$/.test(listType)
    ) {
      const next =
        (!counts.has(indent) ? toFiniteInt(n.listStart) : null) ??
        (counts.get(indent) ?? 0) + 1;
      counts.set(indent, next);
      marker = `${next}. `;
    } else {
      counts.delete(indent);
      marker = /^(?:task|todo)$/.test(listType)
        ? n.checked === true
          ? '[x] '
          : '[ ] '
        : '- ';
    }
    lines.push(`${'  '.repeat(Math.max(0, indent - 1))}${marker}${body}`);
  }
  flush();
  return lines.join('\n');
}

function replaceGridSliceRich(
  tx: Transaction,
  draft: TxDraft,
  targetSel: any,
  nodes: readonly Descendant[],
  selRoot: string | undefined
): boolean {
  const cellPaths = gridPaths(targetSel);
  if (!cellPaths.length) return false;
  const schema = draft.activeSchema;
  for (const cellPath of cellPaths) {
    const cell = getNode(draft, cellPath, selRoot);
    if (!isElementNode(cell)) continue;
    const defChild = createDefaultChildForElement(draft, cell.type);
    const defType = isElementNode(defChild)
      ? defChild.type
      : getDefaultBlockType(draft);
    const blocks = fitNodesToParent(schema, nodes, cell.type, {
      coalesceInline: coalesceAdjacentLeaves,
      createWrapper: (_t, children) => [{ children, type: defType }],
      isInline: (n) => isInline(draft, n),
      recurseAllowed: false,
    });
    if (cell.children.length) {
      tx.removeNodes(cellPath, 0, cell.children.length, selRoot);
    }
    tx.insertNodes(cellPath, 0, blocks.length ? blocks : [defChild], selRoot);
  }
  return true;
}

function fillMissingContentRootsRich(
  doc: DocumentValue | readonly Descendant[],
  schema: CompiledSchema
): DocumentValue | readonly Descendant[] {
  const baseDoc: DocumentValue = Array.isArray(doc)
    ? { children: doc as readonly Descendant[] }
    : isObj(doc) && 'children' in doc
      ? (doc as DocumentValue)
      : { children: [{ children: [{ text: '' }], type: 'paragraph' }] };
  const existingRoots = baseDoc.roots ?? {};
  const missingRoots: Record<string, readonly Descendant[]> = {};
  const scan = (nodes: readonly Descendant[]) =>
    findElement(nodes, (node) => {
      if (!isObj(node.childRoots)) return null;
      const declared = schema.getElementContentRoots(node.type);
      for (const [slot, key] of Object.entries(node.childRoots)) {
        if (
          isString(key) &&
          isSafeObjectKey(key) &&
          Object.hasOwn(declared, slot) &&
          !Object.hasOwn(existingRoots, key) &&
          !Object.hasOwn(missingRoots, key)
        ) {
          missingRoots[key] = [{ children: [{ text: '' }], type: 'paragraph' }];
        }
      }
      return null;
    });
  scan(baseDoc.children);
  for (const nodes of Object.values(existingRoots)) scan(nodes);
  return Object.keys(missingRoots).length
    ? { ...baseDoc, roots: { ...existingRoots, ...missingRoots } }
    : doc;
}

function clearTableCellsInSubtreeRich(
  draft: TxDraft,
  path: Path,
  root?: string
): void {
  const { deleteText, insertNodes, removeNodes } = draft.operations;
  const node = getNode(draft, path, root);
  if (!isElementNode(node)) return;
  if (!TABLE_CELL_TYPES.has(node.type)) {
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      clearTableCellsInSubtreeRich(draft, [...path, i], root);
    }
    return;
  }
  if (!node.children.length) return;
  if (node.children.length > 1) {
    removeNodes(path, 1, node.children.length - 1, root);
  }
  const firstPath = [...path, 0];
  const first = getNode(draft, firstPath, root);
  if (!first) return;
  if (isTextNode(first)) {
    if (first.text.length) deleteText(firstPath, 0, first.text.length, root);
    return;
  }
  const isVoidOrInline = (ch: Descendant) =>
    isTextNode(ch) ||
    (isElementNode(ch) && draft.activeSchema.isInline(ch.type));
  if (
    draft.activeSchema.isVoid(first.type) ||
    TABLE_BOUNDARY_TYPES.has(first.type) ||
    first.type === 'ol' ||
    first.type === 'ul' ||
    !first.children.every(isVoidOrInline)
  ) {
    removeNodes(path, 0, 1, root);
    insertNodes(
      path,
      0,
      [{ children: [{ text: '' }], type: 'paragraph' }],
      root
    );
    return;
  }
  if (
    first.children.length === 1 &&
    isTextNode(first.children[0]) &&
    !first.children[0].text
  ) {
    return;
  }
  if (first.children.length) {
    removeNodes(firstPath, 0, first.children.length, root);
  }
  insertNodes(firstPath, 0, [{ text: '' }], root);
}

function rootsForkRich(
  tx: Transaction,
  newRoot: string,
  o: Readonly<{
    at: Path | Descendant | NodeKey | string;
    root?: string;
    slot: string;
  }>
) {
  const d = getTxDraft(tx);
  assertOpen(d);
  assertSafeObjectKey(newRoot, 'root name');
  if (
    newRoot === 'main' ||
    readRootSafe(d.curValue.roots, newRoot) !== undefined
  ) {
    throw new Error(`Root "${newRoot}" exists`);
  }
  const loc = resolveLocationPath(d, o.at, normalizeRoot(o.root));
  const oNode = loc ? getNode(d, loc.path, loc.root) : null;
  if (!loc || !isElementNode(oNode)) {
    throw new Error(`Invalid target for root slot "${o.slot}"`);
  }
  const cr = asObject(oNode.childRoots) as Record<string, string> | undefined;
  const oldR = cr && Object.hasOwn(cr, o.slot) ? cr[o.slot] : undefined;
  if (!isString(oldR) || !isSafeObjectKey(oldR)) {
    throw new Error(`No root in slot "${o.slot}"`);
  }
  const src = readRootSafe(d.curValue.roots, oldR);
  if (src === undefined) throw new Error(`Missing root "${oldR}"`);
  let seen = false;
  const shared = visitAllRootRefs(
    d.curValue.children,
    d.curValue.roots,
    (ref, n, s, or) => {
      if (ref !== oldR) return false;
      if (seen || n !== oNode || s !== o.slot || or !== loc.root) return true;
      seen = true;
      return false;
    }
  );
  const remap = new Map([[oldR, newRoot]]);
  const prev = d.curSel;
  createRoot(
    d,
    newRoot,
    shared ? copyWithRoots(d, src, remap) : cloneValue(src as Descendant[])
  );
  setNodeProps(
    d,
    loc.path,
    { childRoots: { ...cr, [o.slot]: newRoot } },
    loc.root
  );
  if (!shared) deleteRoot(d, oldR);
  const fc = (
    d.params.editor as
      | { __focusedContentRootCopy?: Record<string, any> | null }
      | undefined
  )?.__focusedContentRootCopy;
  if (shared && fc) {
    const cR = normalizeRoot(fc.ownerRoot);
    const p = fc.ownerPath;
    const sameP =
      Array.isArray(p) &&
      (pathIsAncestor(loc.path, p) ||
        (!pathCompare(p, loc.path) && (!fc.slot || fc.slot === o.slot)));
    if (!(cR === loc.root && sameP) && !(cR !== undefined && remap.has(cR))) {
      return;
    }
  }
  if (!prev || prev.kind === 'record') return;
  const multi = prev.kind === 'multi-range';
  const r0 = multi
    ? trySelectionRoot(prev.ranges[0])
    : prev.kind === 'text'
      ? trySelectionRoot(prev)
      : undefined;
  const selR = normalizeRoot(prev.root ?? r0);
  const root = selR && remap.get(selR);
  if (!root) return;
  const rm = (r: { anchor: Point; focus: Point }) => ({
    anchor: { ...r.anchor, root },
    focus: { ...r.focus, root },
  });
  if (multi) {
    try {
      if (
        !prev.ranges.some(
          (r) => normalizeRoot(resolveSelectionRoot(r) ?? prev.root) !== selR
        )
      ) {
        setSelection(d, { ...prev, ranges: prev.ranges.map(rm), root });
      }
    } catch {
      // ignore mixed-root multi-range
    }
  } else if (prev.kind === 'text') {
    setSelection(d, { ...prev, ...rm(prev), root });
  } else if (prev.kind === 'node' || prev.kind === 'grid') {
    setSelection(d, { ...prev, root });
  }
}

export const ensureRichKitCompiler = (): void => {
  registerRichKitCompiler(richKitCompiler);
  registerRichRuntimeHelpers({
    applyCopyPropertyPolicies: applyCopyPropertyPoliciesRich,
    applyKitInjectsToSpec: applyKitInjectsToSpecRich,
    clearTableCellsInSubtree: clearTableCellsInSubtreeRich,
    extractPlainText: extractPlainTextRich,
    fillMissingContentRoots: fillMissingContentRootsRich,
    forEachInjectProp: forEachInjectPropRich,
    getListKind: getListKindRich,
    injectProps: injectPropsRich,
    normalizeInitialRecords: normalizeInitialRecordsRich,
    rebaseList: rebaseListRich,
    replaceGridSlice: replaceGridSliceRich,
    rootsFork: rootsForkRich,
    runPluginCorrections: runPluginCorrectionsRich,
    validateCommitSchemaSteps: validateCommitSchemaStepsRich,
    validateStepsSchemaProps: validateStepsSchemaPropsRich,
  });
};
