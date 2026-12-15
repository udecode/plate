import {
  type AnyPluginHandle,
  type CapabilitySlot,
  type CommitAdmission,
  type CommitDraft,
  definePlugin,
  type Descendant,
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

/** Declarative specification of a read-projection and write-confinement lens. */
export interface LensDefinition {
  readonly allowWrite?: (draft: CommitDraft) => CommitAdmission;
  readonly blocks?: (block: Descendant) => boolean;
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
  readonly records?: (
    collection: string,
    id: string,
    value: unknown
  ) => boolean;
  readonly roots?: (rootName: string) => boolean;
}

/** Compiled lens handle exposing its capability slot, plugin, and project helper. */
export interface LensHandle {
  readonly capability: CapabilitySlot<Record<string, never>>;
  readonly definition: LensDefinition;
  readonly plugin: AnyPluginHandle;
  readonly project: (nodes: readonly Descendant[]) => readonly Descendant[];
}

function projectNodesWithDef(
  definition: LensDefinition,
  nodes: readonly Descendant[]
): readonly Descendant[] {
  let out = nodes;
  if (typeof definition.blocks === 'function') {
    out = out.filter((b) => definition.blocks?.(b) === true);
  }
  if (typeof definition.projectNodes === 'function') {
    out = definition.projectNodes(out);
  }
  return out;
}

/**
 * Defines a read-projection and write-confinement lens for @plate-business
 * redaction, sensitivity labels, and multi-tab policy enforcement.
 */
export function defineLens(definition: LensDefinition): LensHandle {
  const uid = nextLensUid;
  nextLensUid += 1;
  const lensName = definition.name ?? `lens_${uid}`;
  const isFiltering =
    typeof definition.blocks === 'function' ||
    typeof definition.projectNodes === 'function';
  const effectiveAllowWrite:
    | ((draft: CommitDraft) => CommitAdmission)
    | undefined =
    definition.readOnly === true
      ? () => ({ allow: false, reason: `lens-read-only:${lensName}` })
      : definition.allowWrite
        ? definition.allowWrite
        : isFiltering
          ? (draft) => {
              if (
                draft.steps.some((s) => s.kind !== 'setSelection') &&
                (typeof definition.blocks === 'function' ||
                  projectNodesWithDef(definition, draft.before.children)
                    .length !== draft.before.children.length)
              ) {
                return {
                  allow: false,
                  reason: `lens-filtered-write:${lensName}`,
                };
              }
              return { allow: true };
            }
          : undefined;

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
        const nextChildren = projectNodesWithDef(definition, view.children);
        let nextRoots: Record<string, readonly Descendant[]> | undefined;
        if (view.roots) {
          nextRoots = Object.create(null) as Record<
            string,
            readonly Descendant[]
          >;
          for (const key of Object.keys(view.roots)) {
            if (!isSafeObjectKey(key)) continue;
            if (
              typeof definition.roots === 'function' &&
              !definition.roots(key)
            ) {
              continue;
            }
            if (!Object.hasOwn(view.roots, key)) continue;
            nextRoots[key] = projectNodesWithDef(definition, view.roots[key]);
          }
        }
        let nextRecords = view.records;
        if (view.records) {
          if (typeof definition.records === 'function') {
            const filtered = Object.create(null) as Record<
              string,
              Record<string, unknown>
            >;
            for (const col of Object.keys(view.records)) {
              if (!isSafeObjectKey(col)) continue;
              const srcCol = view.records[col];
              const dstCol = Object.create(null) as Record<string, unknown>;
              let anyKept = false;
              for (const id of Object.keys(srcCol)) {
                if (!isSafeObjectKey(id)) continue;
                if (definition.records(col, id, srcCol[id])) {
                  dstCol[id] = srcCol[id];
                  anyKept = true;
                }
              }
              if (anyKept) filtered[col] = dstCol;
            }
            nextRecords = filtered;
          }
          if (typeof definition.projectRecords === 'function' && nextRecords) {
            nextRecords = definition.projectRecords(nextRecords);
          }
        }
        const nextMeta =
          view.meta && typeof definition.projectMeta === 'function'
            ? definition.projectMeta(view.meta)
            : view.meta;

        return {
          ...view,
          children: nextChildren,
          ...(nextRoots ? { roots: nextRoots } : {}),
          ...(nextRecords ? { records: nextRecords } : {}),
          ...(nextMeta ? { meta: nextMeta } : {}),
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
    plugin,
    project: (nodes) => projectNodesWithDef(definition, nodes),
  };
}

/** Composes multiple LensHandles sequentially into one combined lens. */
export function composeLenses(
  name: string,
  lenses: readonly LensHandle[]
): LensHandle {
  const anyReadOnly = lenses.some((l) => l.definition.readOnly === true);
  return defineLens({
    allowWrite: (draft) => {
      for (const lens of lenses) {
        if (lens.definition.readOnly === true) {
          return {
            allow: false,
            reason: `lens-read-only:${lens.definition.name ?? name}`,
          };
        }
        if (!lens.definition.allowWrite) continue;
        const admission = lens.definition.allowWrite(draft);
        if (!admission.allow) return admission;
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
        if (lens.definition.projectRecords) {
          cur = lens.definition.projectRecords(cur);
        }
      }
      return cur;
    },
    readOnly: anyReadOnly,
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
}): LensHandle {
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
