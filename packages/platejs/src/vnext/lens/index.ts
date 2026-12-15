import {
  type AnyPluginHandle,
  type CapabilitySlot,
  type CommitAdmission,
  type CommitDraft,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type EditorLensPort,
  type ElementNode,
  HOOK_BEFORE_COMMIT,
  HOOK_PROJECT_READ,
  isSafeObjectKey,
  isTextNode,
  type ReadView,
  SyncPolicyPort,
  type TextNode,
} from '../core';

export * from '../core/sensitivity';
export * from '../core/sensitivity-document';

let nextLensUid = 1;

/** Context supplied to block-level EditorLens callbacks. */
export interface EditorLensBlockContext {
  readonly root: string;
}

/** Structured block selection and write-confinement specification. */
export interface EditorLensBlocksSpec {
  readonly canInsert?: (
    node: Descendant,
    ctx: EditorLensBlockContext
  ) => boolean;
  readonly canRemove?: (
    block: Descendant,
    ctx: EditorLensBlockContext
  ) => boolean;
  readonly readOnly?: boolean;
  readonly select?: (
    blocks: readonly Descendant[],
    ctx: EditorLensBlockContext
  ) => readonly number[];
  readonly writable?: (
    block: Descendant,
    ctx: EditorLensBlockContext
  ) => boolean;
}

/** Structured root visibility and mutation policy specification. */
export interface EditorLensRootsSpec {
  readonly allow?: (rootName: string) => boolean;
  readonly allowCreate?: boolean;
  readonly allowDelete?: boolean;
}

/** Mask span returned by an EditorLensTextSpec mask callback. */
export interface EditorLensTextMask {
  readonly end: number;
  readonly replacement?: string;
  readonly start: number;
}

/** Structured text masking specification applied across contiguous leaf runs. */
export interface EditorLensTextSpec {
  readonly mask?: (text: string) => readonly EditorLensTextMask[];
  readonly replacement?: string;
}

/** Per-collection record filtering and projection specification. */
export interface RecordLensSpec {
  readonly fields?: readonly string[];
  readonly project?: (record: unknown, id: string) => unknown;
  readonly readOnly?: boolean;
  readonly where?: (record: unknown, id: string) => boolean;
}

/** Compiled handle describing access and filtering rules for one record collection. */
export interface RecordLensHandle {
  readonly collection: string;
  readonly name: string;
  readonly readOnly: boolean;
  readonly spec: RecordLensSpec;
}

/** Structured multi-collection record access specification. */
export interface EditorLensRecordsSpec {
  readonly defaultAccess?: 'allow' | 'deny' | 'read-only';
  readonly sets?: readonly RecordLensHandle[];
}

/** Declarative specification of a read-projection and write-confinement lens. */
export interface LensDefinition {
  readonly allowWrite?: (draft: CommitDraft) => CommitAdmission;
  readonly blocks?: ((block: Descendant) => boolean) | EditorLensBlocksSpec;
  readonly name?: string;
  readonly projectMeta?: (
    meta: Readonly<Record<string, unknown>>
  ) => Readonly<Record<string, unknown>>;
  readonly projectNodes?: (
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
  readonly projectRecords?: (
    records: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  ) => Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly readOnly?: boolean;
  readonly records?:
    | ((collection: string, id: string, value: unknown) => boolean)
    | EditorLensRecordsSpec;
  readonly roots?: ((rootName: string) => boolean) | EditorLensRootsSpec;
  readonly scopeTags?: readonly string[];
  readonly stateFields?: 'allow' | 'deny' | readonly string[];
  readonly text?: EditorLensTextSpec;
}

/** Compiled editor lens exposing its capability slot, plugin, and project helpers. */
export interface EditorLens extends EditorLensPort {
  readonly capability: CapabilitySlot<Record<string, never>>;
  readonly definition: LensDefinition;
  readonly name: string;
  readonly plugin: AnyPluginHandle;
  readonly project: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly projectValue: (value: DocumentValue) => DocumentValue;
  readonly readOnly: boolean;
  readonly scopeTags?: readonly string[];
}

/** Defines a collection-scoped record lens for use with `defineLens({ records: { sets } })`. */
export function defineRecordLens(
  collection: string | Readonly<{ name: string }>,
  spec: RecordLensSpec = {}
): RecordLensHandle {
  const name = typeof collection === 'string' ? collection : collection.name;
  if (typeof name !== 'string' || name.length === 0 || !isSafeObjectKey(name)) {
    throw new TypeError(`Invalid record lens collection "${String(name)}"`);
  }
  return Object.freeze({
    collection: name,
    name,
    readOnly: spec.readOnly === true,
    spec: Object.freeze({ ...spec }),
  });
}

function applyTextMaskToRuns(
  children: readonly Descendant[],
  maskFn: (text: string) => readonly EditorLensTextMask[],
  defaultReplacement: string
): Descendant[] {
  const walkEl = (el: ElementNode): ElementNode => ({
    ...el,
    children: applyTextMaskToRuns(el.children, maskFn, defaultReplacement),
  });

  const out: Descendant[] = [];
  let i = 0;
  while (i < children.length) {
    const child = children[i];
    if (!isTextNode(child)) {
      out.push(walkEl(child));
      i += 1;
      continue;
    }
    const runStart = i;
    let combined = '';
    while (i < children.length && isTextNode(children[i])) {
      combined += (children[i] as TextNode).text;
      i += 1;
    }
    const rawSpans = maskFn(combined);
    const spans = rawSpans
      .filter(
        (s) =>
          Number.isFinite(s.start) &&
          Number.isFinite(s.end) &&
          s.end > s.start &&
          s.start >= 0
      )
      .map((s) => ({
        end: Math.min(combined.length, s.end),
        replacement: s.replacement ?? defaultReplacement,
        start: Math.max(0, s.start),
      }))
      .sort((a, b) => a.start - b.start || a.end - b.end);

    if (spans.length === 0) {
      for (let k = runStart; k < i; k += 1) out.push(children[k]);
      continue;
    }

    let cursor = 0;
    for (let k = runStart; k < i; k += 1) {
      const leaf = children[k] as TextNode;
      const leafStart = cursor;
      const leafEnd = cursor + leaf.text.length;
      cursor = leafEnd;
      let nextText = '';
      let pos = leafStart;
      for (const hit of spans) {
        if (hit.end <= leafStart) continue;
        if (hit.start >= leafEnd) break;
        if (hit.start > pos) {
          nextText += leaf.text.slice(pos - leafStart, hit.start - leafStart);
        }
        if (hit.start >= leafStart && hit.start < leafEnd) {
          nextText += hit.replacement;
        }
        pos = Math.min(leafEnd, hit.end);
      }
      if (pos < leafEnd) {
        nextText += leaf.text.slice(pos - leafStart);
      }
      out.push(nextText === leaf.text ? leaf : { ...leaf, text: nextText });
    }
  }
  return out;
}

function projectNodesWithDef(
  definition: LensDefinition,
  nodes: readonly Descendant[],
  root = 'main'
): readonly Descendant[] {
  let out = nodes;
  if (typeof definition.blocks === 'function') {
    out = out.filter((b) =>
      (definition.blocks as (block: Descendant) => boolean)(b)
    );
  } else if (
    definition.blocks &&
    typeof definition.blocks.select === 'function'
  ) {
    const indices = definition.blocks.select(out, { root });
    const picked: Descendant[] = [];
    const seen = new Set<number>();
    for (const idx of indices) {
      if (
        Number.isInteger(idx) &&
        idx >= 0 &&
        idx < out.length &&
        !seen.has(idx)
      ) {
        seen.add(idx);
        picked.push(out[idx]);
      }
    }
    out = picked;
  }
  if (definition.text?.mask) {
    out = applyTextMaskToRuns(
      out,
      definition.text.mask,
      definition.text.replacement ?? '[REDACTED]'
    );
  }
  if (typeof definition.projectNodes === 'function') {
    out = definition.projectNodes(out);
  }
  return out;
}

function isRootAllowed(definition: LensDefinition, rootName: string): boolean {
  if (typeof definition.roots === 'function') {
    return definition.roots(rootName);
  }
  if (definition.roots && typeof definition.roots.allow === 'function') {
    return definition.roots.allow(rootName);
  }
  return true;
}

function projectRecordsWithDef(
  definition: LensDefinition,
  records: Readonly<Record<string, Readonly<Record<string, unknown>>>>
): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  let cur = records;
  if (typeof definition.records === 'function') {
    const pred = definition.records;
    const filtered = Object.create(null) as Record<
      string,
      Record<string, unknown>
    >;
    for (const col of Object.keys(cur)) {
      if (!isSafeObjectKey(col)) continue;
      const srcCol = cur[col];
      const dstCol = Object.create(null) as Record<string, unknown>;
      let anyKept = false;
      for (const id of Object.keys(srcCol)) {
        if (!isSafeObjectKey(id)) continue;
        if (pred(col, id, srcCol[id])) {
          dstCol[id] = srcCol[id];
          anyKept = true;
        }
      }
      if (anyKept) filtered[col] = dstCol;
    }
    cur = filtered;
  } else if (definition.records && typeof definition.records === 'object') {
    const spec = definition.records;
    const setMap = new Map<string, RecordLensHandle>();
    for (const handle of spec.sets ?? []) {
      setMap.set(handle.collection, handle);
    }
    const defaultAccess = spec.defaultAccess ?? 'allow';
    const filtered = Object.create(null) as Record<
      string,
      Record<string, unknown>
    >;
    for (const col of Object.keys(cur)) {
      if (!isSafeObjectKey(col)) continue;
      const handle = setMap.get(col);
      if (!handle && defaultAccess === 'deny') continue;
      const srcCol = cur[col];
      const dstCol = Object.create(null) as Record<string, unknown>;
      let anyKept = false;
      for (const id of Object.keys(srcCol)) {
        if (!isSafeObjectKey(id)) continue;
        let rec = srcCol[id];
        if (handle?.spec.where && !handle.spec.where(rec, id)) continue;
        if (handle?.spec.project) {
          rec = handle.spec.project(rec, id);
        } else if (
          handle?.spec.fields &&
          rec !== null &&
          typeof rec === 'object' &&
          !Array.isArray(rec)
        ) {
          const picked: Record<string, unknown> = {};
          const srcRec = rec as Record<string, unknown>;
          for (const field of handle.spec.fields) {
            if (isSafeObjectKey(field) && Object.hasOwn(srcRec, field)) {
              picked[field] = srcRec[field];
            }
          }
          rec = picked;
        }
        dstCol[id] = rec;
        anyKept = true;
      }
      if (anyKept) filtered[col] = dstCol;
    }
    cur = filtered;
  }
  if (typeof definition.projectRecords === 'function') {
    cur = definition.projectRecords(cur);
  }
  return cur;
}

function checkRecordsWriteAdmission(
  definition: LensDefinition,
  draft: CommitDraft,
  lensName: string
): CommitAdmission | null {
  if (!definition.records || typeof definition.records === 'function') {
    return null;
  }
  const spec = definition.records;
  const setMap = new Map<string, RecordLensHandle>();
  for (const handle of spec.sets ?? []) {
    setMap.set(handle.collection, handle);
  }
  const defaultAccess = spec.defaultAccess ?? 'allow';
  for (const step of draft.steps) {
    if (step.kind !== 'recordOp') continue;
    const handle = setMap.get(step.collection);
    if (handle) {
      if (handle.readOnly) {
        return {
          allow: false,
          reason: `lens-record-read-only:${lensName}:${step.collection}`,
        };
      }
      continue;
    }
    if (defaultAccess === 'deny' || defaultAccess === 'read-only') {
      return {
        allow: false,
        reason: `lens-record-denied:${lensName}:${step.collection}`,
      };
    }
  }
  return null;
}

function checkRootsWriteAdmission(
  definition: LensDefinition,
  draft: CommitDraft,
  lensName: string
): CommitAdmission | null {
  if (!definition.roots || typeof definition.roots === 'function') {
    return null;
  }
  const spec = definition.roots;
  for (const step of draft.steps) {
    if (step.kind === 'rootOp') {
      if (step.op === 'create' && spec.allowCreate === false) {
        return {
          allow: false,
          reason: `lens-root-create-denied:${lensName}:${step.root}`,
        };
      }
      if (step.op === 'delete' && spec.allowDelete === false) {
        return {
          allow: false,
          reason: `lens-root-delete-denied:${lensName}:${step.root}`,
        };
      }
      if (spec.allow && !spec.allow(step.root)) {
        return {
          allow: false,
          reason: `lens-root-denied:${lensName}:${step.root}`,
        };
      }
    }
  }
  return null;
}

/**
 * Defines a read-projection and write-confinement lens for @plate-business
 * redaction, sensitivity labels, and multi-tab policy enforcement.
 */
export function defineLens(definition: LensDefinition): EditorLens {
  const uid = nextLensUid;
  nextLensUid += 1;
  const lensName = definition.name ?? `lens_${uid}`;
  const blocksReadOnly =
    typeof definition.blocks === 'object' &&
    definition.blocks !== null &&
    definition.blocks.readOnly === true;
  const isReadOnly = definition.readOnly === true || blocksReadOnly;
  const isFiltering =
    definition.blocks !== undefined ||
    typeof definition.projectNodes === 'function' ||
    definition.text?.mask !== undefined;

  const hasRecordOrRootWritePolicy =
    (typeof definition.records === 'object' && definition.records !== null) ||
    (typeof definition.roots === 'object' && definition.roots !== null);

  const effectiveAllowWrite:
    | ((draft: CommitDraft) => CommitAdmission)
    | undefined = isReadOnly
    ? () => ({ allow: false, reason: `lens-read-only:${lensName}` })
    : definition.allowWrite || isFiltering || hasRecordOrRootWritePolicy
      ? (draft) => {
          const rootDenied = checkRootsWriteAdmission(
            definition,
            draft,
            lensName
          );
          if (rootDenied) return rootDenied;
          const recordDenied = checkRecordsWriteAdmission(
            definition,
            draft,
            lensName
          );
          if (recordDenied) return recordDenied;
          if (definition.allowWrite) {
            return definition.allowWrite(draft);
          }
          if (
            isFiltering &&
            draft.steps.some(
              (s) => s.kind !== 'setSelection' && s.kind !== 'recordOp'
            ) &&
            (definition.blocks !== undefined ||
              projectNodesWithDef(definition, draft.before.children).length !==
                draft.before.children.length)
          ) {
            return {
              allow: false,
              reason: `lens-filtered-write:${lensName}`,
            };
          }
          return { allow: true };
        }
      : undefined;

  const projectValue = (value: DocumentValue): DocumentValue => {
    const nextChildren = isRootAllowed(definition, 'main')
      ? projectNodesWithDef(definition, value.children, 'main')
      : [];
    let nextRoots: Record<string, readonly Descendant[]> | undefined;
    if (value.roots) {
      nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
      for (const key of Object.keys(value.roots)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(value.roots, key)) continue;
        if (!isRootAllowed(definition, key)) continue;
        nextRoots[key] = projectNodesWithDef(definition, value.roots[key], key);
      }
    }
    const nextRecords = value.records
      ? projectRecordsWithDef(definition, value.records)
      : undefined;
    const nextMeta =
      value.meta && typeof definition.projectMeta === 'function'
        ? definition.projectMeta(value.meta)
        : value.meta;

    return {
      children: nextChildren,
      ...(nextRoots ? { roots: nextRoots } : {}),
      ...(nextRecords ? { records: nextRecords } : {}),
      ...(nextMeta ? { meta: nextMeta } : {}),
    };
  };

  const hookMask =
    HOOK_PROJECT_READ | (effectiveAllowWrite ? HOOK_BEFORE_COMMIT : 0);

  const capability: CapabilitySlot<Record<string, never>> = {
    createSessionState: (host) => ({
      beforeCommit: effectiveAllowWrite
        ? (draft) => {
            if (
              draft.meta.origin === 'sync:remote' &&
              host.getPort(SyncPolicyPort)?.isApplyingTrustedRemote?.() === true
            ) {
              return { allow: true };
            }
            return effectiveAllowWrite(draft);
          }
        : undefined,
      projectRead: (view: ReadView): ReadView => {
        const projected = projectValue({
          children: view.children,
          meta: view.meta,
          records: view.records,
          roots: view.roots,
        });
        return {
          ...view,
          children: projected.children,
          ...(projected.roots ? { roots: projected.roots } : {}),
          ...(projected.records ? { records: projected.records } : {}),
          ...(projected.meta ? { meta: projected.meta } : {}),
        };
      },
      state: {},
    }),
    hookMask,
    id: Symbol(`platejs.vnext.lens.${lensName}.${uid}`),
    // Run AFTER authored (20) so sensitivity redaction covers final projected text
    priority: 25,
  };

  const plugin = definePlugin({
    capabilities: [capability],
    key: `lens:${lensName}:${uid}`,
  });

  return {
    capability,
    definition,
    name: lensName,
    plugin,
    project: (nodes, root = 'main') =>
      projectNodesWithDef(definition, nodes, root),
    projectValue,
    readOnly: isReadOnly,
    ...(definition.scopeTags ? { scopeTags: definition.scopeTags } : {}),
  };
}

/** Composes multiple EditorLenses sequentially into one combined lens. */
export function composeLenses(
  name: string,
  lenses: readonly EditorLens[]
): EditorLens {
  const anyReadOnly = lenses.some((l) => l.readOnly);
  const scopeTags = lenses.flatMap((l) => l.scopeTags ?? []);
  return defineLens({
    allowWrite: (draft) => {
      for (const lens of lenses) {
        if (lens.readOnly) {
          return {
            allow: false,
            reason: `lens-read-only:${lens.name}`,
          };
        }
        const rootDenied = checkRootsWriteAdmission(
          lens.definition,
          draft,
          lens.name
        );
        if (rootDenied) return rootDenied;
        const recordDenied = checkRecordsWriteAdmission(
          lens.definition,
          draft,
          lens.name
        );
        if (recordDenied) return recordDenied;
        if (lens.definition.allowWrite) {
          const admission = lens.definition.allowWrite(draft);
          if (!admission.allow) return admission;
        }
      }
      return { allow: true };
    },
    name,
    projectMeta: (meta) => {
      let cur = meta;
      for (const lens of lenses) {
        if (lens.definition.projectMeta) cur = lens.definition.projectMeta(cur);
      }
      return cur;
    },
    projectNodes: (nodes) => {
      let cur = nodes;
      for (const lens of lenses) {
        cur = lens.project(cur);
      }
      return cur;
    },
    projectRecords: (records) => {
      let cur = records;
      for (const lens of lenses) {
        cur = projectRecordsWithDef(lens.definition, cur);
      }
      return cur;
    },
    readOnly: anyReadOnly,
    roots: (rootName) =>
      lenses.every((lens) => isRootAllowed(lens.definition, rootName)),
    ...(scopeTags.length > 0 ? { scopeTags } : {}),
  });
}

function toGlobalRegex(pattern: RegExp): RegExp {
  const flags = pattern.flags.includes('g')
    ? pattern.flags
    : `${pattern.flags}g`;
  return new RegExp(pattern.source, flags);
}

function redactUnknownValue(
  value: unknown,
  re: RegExp,
  replacement: string
): unknown {
  if (typeof value === 'string') {
    re.lastIndex = 0;
    return value.replace(re, replacement);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknownValue(item, re, replacement));
  }
  if (value !== null && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src)) {
      if (!isSafeObjectKey(k)) continue;
      out[k] = redactUnknownValue(src[k], re, replacement);
    }
    return out;
  }
  return value;
}

function redactAdjacentTextRuns(
  children: readonly Descendant[],
  re: RegExp,
  replacement: string,
  redactElement: (el: ElementNode) => ElementNode
): Descendant[] {
  const out: Descendant[] = [];
  let i = 0;
  while (i < children.length) {
    const child = children[i];
    if (!isTextNode(child)) {
      out.push(redactElement(child));
      i += 1;
      continue;
    }
    // Collect maximal contiguous run of text leaves so split-leaf secrets cannot evade redaction
    const runStart = i;
    let combined = '';
    while (i < children.length && isTextNode(children[i])) {
      combined += (children[i] as TextNode).text;
      i += 1;
    }
    const runLen = i - runStart;
    re.lastIndex = 0;
    if (runLen === 1) {
      const leaf = children[runStart] as TextNode;
      const nextText = combined.replace(re, replacement);
      out.push(nextText === leaf.text ? leaf : { ...leaf, text: nextText });
      continue;
    }
    const matches: Array<{ end: number; start: number }> = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(combined)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      matches.push({ end: m.index + m[0].length, start: m.index });
    }
    if (matches.length === 0) {
      for (let k = runStart; k < i; k += 1) out.push(children[k]);
      continue;
    }
    // Distribute replacements across leaf slices while preserving marks on unredacted segments
    let cursor = 0;
    for (let k = runStart; k < i; k += 1) {
      const leaf = children[k] as TextNode;
      const leafStart = cursor;
      const leafEnd = cursor + leaf.text.length;
      cursor = leafEnd;
      let nextText = '';
      let pos = leafStart;
      for (const hit of matches) {
        if (hit.end <= leafStart) continue;
        if (hit.start >= leafEnd) break;
        if (hit.start > pos) {
          nextText += leaf.text.slice(pos - leafStart, hit.start - leafStart);
        }
        if (hit.start >= leafStart && hit.start < leafEnd) {
          nextText += replacement;
        }
        pos = Math.min(leafEnd, hit.end);
      }
      if (pos < leafEnd) {
        nextText += leaf.text.slice(pos - leafStart);
      }
      out.push(nextText === leaf.text ? leaf : { ...leaf, text: nextText });
    }
  }
  return out;
}

/** Creates a redaction lens masking matched patterns and optionally blocking writes. */
export function createSensitivityLens(options: {
  readonly name?: string;
  readonly pattern: RegExp;
  readonly readOnly?: boolean;
  readonly replacement?: string;
}): EditorLens {
  const replacement = options.replacement ?? '[REDACTED]';
  const globalRe = toGlobalRegex(options.pattern);

  const redactElement = (el: ElementNode): ElementNode => {
    const nextEl: Record<string, unknown> = {};
    for (const k of Object.keys(el)) {
      if (!isSafeObjectKey(k)) continue;
      if (k === 'children' || k === 'type') {
        nextEl[k] = el[k];
      } else {
        nextEl[k] = redactUnknownValue(el[k], globalRe, replacement);
      }
    }
    nextEl.children = redactAdjacentTextRuns(
      el.children,
      globalRe,
      replacement,
      redactElement
    );
    return nextEl as unknown as ElementNode;
  };

  const redactNodes = (nodes: readonly Descendant[]): Descendant[] =>
    redactAdjacentTextRuns(nodes, globalRe, replacement, redactElement);

  return defineLens({
    allowWrite: options.readOnly
      ? () => ({ allow: false, reason: 'lens-read-only' })
      : undefined,
    name: options.name ?? 'sensitivity',
    projectMeta: (meta) =>
      redactUnknownValue(meta, globalRe, replacement) as Readonly<
        Record<string, unknown>
      >,
    projectNodes: redactNodes,
    projectRecords: (records) =>
      redactUnknownValue(records, globalRe, replacement) as Readonly<
        Record<string, Readonly<Record<string, unknown>>>
      >,
    readOnly: options.readOnly,
  });
}
