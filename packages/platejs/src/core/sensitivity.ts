/** Structural record field descriptor carrying an optional sensitivity ACL floor. */
export type SchemaRecordField = Readonly<{
  acl?: Readonly<{
    sensitivity?: SensitivityLabel | string;
  }>;
}>;

/** Structural record-set schema descriptor supplying static field sensitivity floors. */
export type SchemaRecordSet = Readonly<{
  fields?: Readonly<Record<string, SchemaRecordField>>;
  mixins?: Readonly<
    Record<string, Readonly<Record<string, SchemaRecordField>>>
  >;
}>;

const FORBIDDEN_KEYS =
  /*#__PURE__*/
  new Set(['__proto__', 'constructor', 'prototype']);
const MAX_IDENTIFIER_LENGTH = 128;
const MAX_LEVELS = 64;
const MAX_COMPARTMENTS = 256;

/** Default property key inspected on elements, text marks, and records for sensitivity labels. */
export const DEFAULT_SENSITIVITY_PROPERTY = 'sensitivity';

/** Monotonic security sensitivity label `(level, compartments)` in a product join-semilattice. */
export type SensitivityLabel = Readonly<{
  compartments?: readonly string[];
  level: string;
}>;

/** Configuration for `defineSensitivityLattice`. */
export type SensitivityLatticeSpec<
  TLevel extends string = string,
  TCompartment extends string = string,
> = Readonly<{
  /** Optional closed set of permitted compartments; omit to permit any validated compartment identifier. */
  compartments?: readonly TCompartment[];
  /** Strictly ordered sensitivity levels from lowest (`bottom`) to highest (`top`). */
  levels: readonly [TLevel, ...TLevel[]];
}>;

/**
 * Frozen monotonic product join-semilattice `(L, ⊑, ⊔, ⊥, ⊤)` over ordered levels
 * and unordered need-to-know compartments.
 */
export type SensitivityLattice<
  TLevel extends string = string,
  TCompartment extends string = string,
> = Readonly<{
  /** Lowest label `(levels[0], ∅)`. */
  bottom: SensitivityLabel;
  /** Optional closed compartment set (`undefined` permits open validated compartments). */
  compartments: readonly TCompartment[] | undefined;
  /** Returns `true` iff `clearance ⊒ label` (`clearance.level >= label.level` and `label.compartments ⊆ clearance.compartments`). */
  dominates: (clearance: SensitivityLabel, label: SensitivityLabel) => boolean;
  /** Structural equality after normalization. */
  equals: (left: SensitivityLabel, right: SensitivityLabel) => boolean;
  /** Deterministic canonical fingerprint binding ordered levels and optional compartment set. */
  fingerprint: string;
  /** Returns `true` iff `value` is a valid label in this lattice. */
  isValid: (value: unknown) => value is SensitivityLabel;
  /** Least upper bound `left ⊔ right` = `(max(level), compartments ∪)`. */
  join: (left: SensitivityLabel, right: SensitivityLabel) => SensitivityLabel;
  /** Least upper bound over an iterable of labels (returns `bottom` when empty). */
  joinAll: (
    labels: Iterable<SensitivityLabel | null | undefined>
  ) => SensitivityLabel;
  /** Ordered sensitivity levels from lowest to highest. */
  levels: readonly TLevel[];
  /** Validates and canonicalizes a label (sorted deduplicated compartments; omitted when empty). */
  normalize: (label: unknown) => SensitivityLabel;
  /** Returns the numeric rank `0..levels.length - 1` of `level`, or `-1` if unknown. */
  rankOf: (level: string) => number;
  /** Highest label `(levels[last], compartments ?? ∅)`. */
  top: SensitivityLabel;
}>;

/** Declassification decision returned by `propagateTaint({ declassify })`. */
export type SensitivityDeclassification = Readonly<{
  /** Target sensitivity label to apply. */
  label: SensitivityLabel;
  /**
   * When `true` (default), severs outgoing dependency edges of this node before
   * Tarjan SCC condensation so upstream taint and upstream cycles do not flow through.
   * When `false`, replaces only the node's own direct seed while still joining upstream dependencies.
   */
  sever?: boolean;
}>;

/** Context supplied to `propagateTaint({ declassify })`. */
export type PropagateTaintDeclassifyContext<TNode extends string> = Readonly<{
  node: TNode;
  seed: SensitivityLabel | undefined;
}>;

/** Cycle-handling strategy for strongly connected components in `propagateTaint`. */
export type TaintCyclePolicy = 'fail-closed' | 'join-inputs';

/** Options for O(V + E) Tarjan SCC transitive taint propagation. */
export type PropagateTaintOptions<TNode extends string = string> = Readonly<{
  /**
   * How cycles (SCCs with `size > 1` or self-loop) are labeled:
   * - `'fail-closed'` (default): joins the SCC with `cycleLabel` (defaults to `lattice.top`).
   * - `'join-inputs'`: joins seeds and external incoming edges across the SCC without escalating pure cycles.
   */
  cycleLabel?: SensitivityLabel;
  cyclePolicy?: TaintCyclePolicy;
  /** Optional explicit declassification hook per node. */
  declassify?: (
    node: TNode,
    context: PropagateTaintDeclassifyContext<TNode>
  ) => SensitivityDeclassification | undefined;
  /** Directed dependency edges: `node` depends on each returned dependency ID. */
  dependencies: (node: TNode) => Iterable<string>;
  lattice?: SensitivityLattice;
  /** Universe of nodes to evaluate. */
  nodes: Iterable<TNode>;
  /** Initial sensitivity seed per node (defaults to `lattice.bottom`). */
  seedLabel?: (node: TNode) => SensitivityLabel | undefined;
  /**
   * Precedence when both `seedLabel(node)` (above `bottom`) and `declassify(node)` exist:
   * - `'declassify-wins'` (default): `declassify` overrides seed.
   * - `'seed-wins'`: a non-bottom seed (e.g., parse error) bypasses `declassify`.
   */
  seedPrecedence?: 'declassify-wins' | 'seed-wins';
  /** Label assigned to any referenced dependency absent from `nodes` (defaults to `lattice.top`, fail-closed). */
  unknownDependencyLabel?: SensitivityLabel;
}>;

/** Result of `propagateTaint`. */
export type PropagateTaintResult<TNode extends string = string> = Readonly<{
  /** Strongly connected components that contain at least one cycle. */
  cycles: ReadonlyArray<readonly TNode[]>;
  /** Final propagated monotonic sensitivity label per node. */
  labels: ReadonlyMap<TNode, SensitivityLabel>;
  /** Deterministic graph work count (nodes + traversed edges). */
  workCount: number;
}>;

/** Structural source or compiled editor schema supplying static `#1` record field `acl.sensitivity` floors. */
export type SchemaSensitivitySource =
  | CompiledSchemaSensitivityView
  | Readonly<{
      records?:
        | Readonly<Record<string, SchemaRecordSet>>
        | ReadonlyArray<Readonly<{ name: string; spec: SchemaRecordSet }>>;
    }>;

/** Options for reading sensitivity labels from documents, nodes, and records. */
export type ReadDocumentSensitivityOptions = Readonly<{
  /** Property key inspected on blocks, text marks, and records (default `'sensitivity'`). */
  labelProperty?: string;
  lattice?: SensitivityLattice;
  /** Optional compiled or source editor schema for static `#1` record field `acl.sensitivity` floors. */
  schema?: SchemaSensitivitySource | null;
}>;

/** Minimal structural view of a compiled schema's record field sensitivity ACLs. */
export type CompiledSchemaSensitivityView = Readonly<{
  recordSets: ReadonlyMap<
    string,
    Readonly<{
      fields?: ReadonlyMap<
        string,
        Readonly<{ acl?: Readonly<{ sensitivity?: SensitivityLabel }> }>
      >;
      mixins?: ReadonlyMap<
        string,
        ReadonlyMap<
          string,
          Readonly<{ acl?: Readonly<{ sensitivity?: SensitivityLabel }> }>
        >
      >;
    }>
  >;
}>;

/** Effective sensitivity summary computed across a document's blocks, roots, and `#1` records. */
export type DocumentSensitivitySummary = Readonly<{
  byBlockId: ReadonlyMap<string, SensitivityLabel>;
  byRecord: ReadonlyMap<string, ReadonlyMap<string, SensitivityLabel>>;
  maxLabel: SensitivityLabel;
}>;

const isSafeIdentifier = (value: unknown): value is string => {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_IDENTIFIER_LENGTH
  ) {
    return false;
  }
  if (FORBIDDEN_KEYS.has(value) || value.includes('\0')) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (code >= 0xd8_00 && code <= 0xdf_ff) return false;
  }

  return true;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;

  return proto === Object.prototype || proto === null;
};

/** Computes a deterministic 64-bit FNV-1a hex digest for canonical hashing. */
export const fnv1a64Hex = (input: string): string => {
  const hi = 0xcb_f2_9c_e4n;
  const lo = 0x84_22_23_25n;
  let hash = (hi << 32n) | lo;
  const prime = 0x1_00_00_00_01_b3n;
  const mask = 0xff_ff_ff_ff_ff_ff_ff_ffn;

  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }

  return hash.toString(16).padStart(16, '0');
};

/**
 * Define a frozen monotonic sensitivity-label join-semilattice `(levels, compartments)`.
 * Levels are strictly ordered from lowest (`bottom`) to highest (`top`).
 */
export const defineSensitivityLattice = <
  const TLevel extends string,
  const TCompartment extends string = string,
>(
  spec: SensitivityLatticeSpec<TLevel, TCompartment>
): SensitivityLattice<TLevel, TCompartment> => {
  if (!isPlainObject(spec)) {
    throw new TypeError('defineSensitivityLattice(spec) requires an object.');
  }
  if (
    !Array.isArray(spec.levels) ||
    spec.levels.length === 0 ||
    spec.levels.length > MAX_LEVELS
  ) {
    throw new RangeError(
      `defineSensitivityLattice.levels must contain 1..${MAX_LEVELS} level names.`
    );
  }

  const levelRank = new Map<string, number>();
  const levels: TLevel[] = [];

  for (let i = 0; i < spec.levels.length; i += 1) {
    const level = spec.levels[i] as unknown;

    if (!isSafeIdentifier(level)) {
      throw new TypeError(
        `Invalid sensitivity level identifier at index ${i}.`
      );
    }
    if (levelRank.has(level)) {
      throw new TypeError(`Duplicate sensitivity level "${level}".`);
    }
    levelRank.set(level, i);
    levels.push(level as TLevel);
  }

  let allowedCompartments: ReadonlySet<string> | undefined;
  let sortedCompartments: readonly TCompartment[] | undefined;

  if (spec.compartments !== undefined) {
    if (
      !Array.isArray(spec.compartments) ||
      spec.compartments.length > MAX_COMPARTMENTS
    ) {
      throw new RangeError(
        `defineSensitivityLattice.compartments must contain at most ${MAX_COMPARTMENTS} entries.`
      );
    }
    const compSet = new Set<string>();

    for (const comp of spec.compartments) {
      if (!isSafeIdentifier(comp)) {
        throw new TypeError(
          `Invalid sensitivity compartment identifier "${String(comp)}".`
        );
      }
      compSet.add(comp);
    }
    allowedCompartments = compSet;
    sortedCompartments = Object.freeze([...compSet].sort() as TCompartment[]);
  }

  const frozenLevels = Object.freeze(levels);
  const bottomLevel = frozenLevels[0] ?? '';
  const topLevel = frozenLevels.at(-1) ?? bottomLevel;
  const bottom: SensitivityLabel = Object.freeze({
    level: bottomLevel,
  });
  const top: SensitivityLabel = Object.freeze(
    sortedCompartments && sortedCompartments.length > 0
      ? {
          compartments: sortedCompartments,
          level: topLevel,
        }
      : {
          level: topLevel,
        }
  );

  const normalize = (raw: unknown): SensitivityLabel => {
    if (!isPlainObject(raw) || Object.getOwnPropertySymbols(raw).length > 0) {
      throw new TypeError('SensitivityLabel must be a plain object.');
    }
    for (const key of Object.keys(raw)) {
      if (key !== 'level' && key !== 'compartments') {
        throw new TypeError(`Unknown property "${key}" on SensitivityLabel.`);
      }
    }
    const { level } = raw;

    if (typeof level !== 'string' || !levelRank.has(level)) {
      throw new TypeError(
        `Unknown sensitivity level "${String(level)}" for this lattice.`
      );
    }
    if (raw.compartments === undefined) {
      return Object.freeze({ level });
    }
    if (
      !Array.isArray(raw.compartments) ||
      raw.compartments.length > MAX_COMPARTMENTS
    ) {
      throw new TypeError(
        'SensitivityLabel.compartments must be an array of valid compartment identifiers.'
      );
    }
    const compSet = new Set<string>();

    for (const comp of raw.compartments) {
      if (!isSafeIdentifier(comp)) {
        throw new TypeError(
          `Invalid sensitivity compartment "${String(comp)}".`
        );
      }
      if (allowedCompartments && !allowedCompartments.has(comp)) {
        throw new TypeError(
          `Unknown sensitivity compartment "${comp}" for this lattice.`
        );
      }
      compSet.add(comp);
    }
    if (compSet.size === 0) {
      return Object.freeze({ level });
    }

    return Object.freeze({
      compartments: Object.freeze([...compSet].sort()),
      level,
    });
  };

  const isValid = (value: unknown): value is SensitivityLabel => {
    try {
      normalize(value);

      return true;
    } catch {
      return false;
    }
  };

  const rankOf = (level: string): number => levelRank.get(level) ?? -1;

  const join = (
    left: SensitivityLabel,
    right: SensitivityLabel
  ): SensitivityLabel => {
    const a = normalize(left);
    const b = normalize(right);
    const aRank = levelRank.get(a.level) ?? -1;
    const bRank = levelRank.get(b.level) ?? -1;
    const level = aRank >= bRank ? a.level : b.level;

    if (!a.compartments && !b.compartments) {
      return Object.freeze({ level });
    }
    const merged = new Set<string>();

    if (a.compartments) {
      for (const c of a.compartments) merged.add(c);
    }
    if (b.compartments) {
      for (const c of b.compartments) merged.add(c);
    }

    return Object.freeze({
      compartments: Object.freeze([...merged].sort()),
      level,
    });
  };

  const joinAll = (
    labels: Iterable<SensitivityLabel | null | undefined>
  ): SensitivityLabel => {
    let acc: SensitivityLabel | undefined;

    for (const item of labels) {
      if (!item) continue;
      acc = acc ? join(acc, item) : normalize(item);
    }

    return acc ?? bottom;
  };

  const dominates = (
    clearance: SensitivityLabel,
    label: SensitivityLabel
  ): boolean => {
    const c = normalize(clearance);
    const l = normalize(label);

    if ((levelRank.get(c.level) ?? -1) < (levelRank.get(l.level) ?? -1)) {
      return false;
    }
    if (!l.compartments || l.compartments.length === 0) return true;
    if (!c.compartments || c.compartments.length < l.compartments.length) {
      return false;
    }
    const cSet = new Set(c.compartments);

    for (const comp of l.compartments) {
      if (!cSet.has(comp)) return false;
    }

    return true;
  };

  const equals = (left: SensitivityLabel, right: SensitivityLabel): boolean => {
    const a = normalize(left);
    const b = normalize(right);

    if (a.level !== b.level) return false;
    const ac = a.compartments;
    const bc = b.compartments;

    if (!ac && !bc) return true;
    if (!ac || !bc || ac.length !== bc.length) return false;
    for (let i = 0; i < ac.length; i += 1) {
      if (ac[i] !== bc[i]) return false;
    }

    return true;
  };

  const canonicalDescriptor = JSON.stringify({
    compartments: sortedCompartments ?? null,
    levels: frozenLevels,
  });
  const fingerprint = `slat1:${fnv1a64Hex(canonicalDescriptor)}:${frozenLevels.length}`;

  return Object.freeze({
    bottom,
    compartments: sortedCompartments,
    dominates,
    equals,
    fingerprint,
    isValid,
    join,
    joinAll,
    levels: frozenLevels,
    normalize,
    rankOf,
    top,
  });
};

/** Built-in default 4-tier monotonic sensitivity lattice (`public < internal < confidential < restricted`). */
export const DEFAULT_SENSITIVITY_LATTICE =
  /*#__PURE__*/
  defineSensitivityLattice({
    levels: ['public', 'internal', 'confidential', 'restricted'] as const,
  });

/** Convenience helper computing `left ⊔ right` on `lattice`. */
export const joinSensitivity = (
  lattice: SensitivityLattice,
  left: SensitivityLabel,
  right: SensitivityLabel
): SensitivityLabel => lattice.join(left, right);

/** Convenience helper checking `clearance ⊒ label` on `lattice`. */
export const dominatesSensitivity = (
  lattice: SensitivityLattice,
  clearance: SensitivityLabel,
  label: SensitivityLabel
): boolean => lattice.dominates(clearance, label);

/**
 * Pure O(V + E) iterative Tarjan SCC transitive taint propagation over any
 * directed dependency graph.
 *
 * - Severing declassifications (`declassify(u) -> { label, sever: true }`) cut
 *   outgoing dependency edges before SCC condensation so upstream cycles do not
 *   pull declassified nodes into fail-closed SCCs.
 * - Non-severing declassifications (`sever: false`) override only the node's own
 *   seed while continuing to propagate upstream dependencies.
 * - Dependencies outside `nodes` receive `unknownDependencyLabel` (default `lattice.top`).
 */
export const propagateTaint = <TNode extends string = string>(
  options: PropagateTaintOptions<TNode>
): PropagateTaintResult<TNode> => {
  const lattice = options.lattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const cyclePolicy = options.cyclePolicy ?? 'fail-closed';
  const seedPrecedence = options.seedPrecedence ?? 'declassify-wins';
  const unknownDepLabel = options.unknownDependencyLabel
    ? lattice.normalize(options.unknownDependencyLabel)
    : lattice.top;
  const cycleLabel = options.cycleLabel
    ? lattice.normalize(options.cycleLabel)
    : lattice.top;

  const nodeList: TNode[] = [];
  const nodeSet = new Set<string>();

  for (const node of options.nodes) {
    if (!nodeSet.has(node)) {
      nodeSet.add(node);
      nodeList.push(node);
    }
  }

  let workCount = nodeList.length;

  // 1. Pre-evaluate seeds, declassifications, and effective edges (pre-Tarjan severing).
  const initialSeed = new Map<TNode, SensitivityLabel>();
  const severed = new Set<TNode>();
  const adj = new Map<TNode, TNode[]>();
  const hasUnknownDep = new Set<TNode>();

  for (const node of nodeList) {
    const rawSeed = options.seedLabel?.(node);
    const normalizedSeed = rawSeed ? lattice.normalize(rawSeed) : undefined;
    const hasNonBottomSeed =
      normalizedSeed !== undefined &&
      !lattice.equals(normalizedSeed, lattice.bottom);

    let effectiveSeed = normalizedSeed ?? lattice.bottom;
    let isSevered = false;

    if (
      options.declassify &&
      !(seedPrecedence === 'seed-wins' && hasNonBottomSeed)
    ) {
      const decision = options.declassify(node, {
        node,
        seed: normalizedSeed,
      });

      if (decision) {
        effectiveSeed = lattice.normalize(decision.label);
        isSevered = decision.sever !== false;
      }
    }

    initialSeed.set(node, effectiveSeed);
    if (isSevered) {
      severed.add(node);
      adj.set(node, []);
      continue;
    }

    const deps: TNode[] = [];
    const seenDeps = new Set<string>();

    for (const rawDep of options.dependencies(node)) {
      workCount += 1;
      if (!nodeSet.has(rawDep)) {
        hasUnknownDep.add(node);
        continue;
      }
      if (!seenDeps.has(rawDep)) {
        seenDeps.add(rawDep);
        deps.push(rawDep as TNode);
      }
    }
    adj.set(node, deps);
  }

  // 2. Iterative Tarjan SCC. Note: Tarjan emits SCCs in reverse topological order
  //    of outgoing edges (`u -> dep`), which means dependencies are emitted BEFORE
  //    their dependents — the exact evaluation order needed for bottom-up taint propagation.
  let nextIndex = 0;
  const indices = new Map<TNode, number>();
  const lowlink = new Map<TNode, number>();
  const onStack = new Set<TNode>();
  const tarjanStack: TNode[] = [];
  const sccs: TNode[][] = [];

  type Frame = { edgeIdx: number; node: TNode };

  for (const start of nodeList) {
    if (indices.has(start)) continue;

    const callStack: Frame[] = [{ edgeIdx: 0, node: start }];

    indices.set(start, nextIndex);
    lowlink.set(start, nextIndex);
    nextIndex += 1;
    tarjanStack.push(start);
    onStack.add(start);

    while (callStack.length > 0) {
      const top = callStack.at(-1);

      if (!top) break;
      const neighbors = adj.get(top.node) ?? [];

      if (top.edgeIdx < neighbors.length) {
        const dep = neighbors[top.edgeIdx];

        top.edgeIdx += 1;
        if (dep === undefined) continue;
        if (!indices.has(dep)) {
          indices.set(dep, nextIndex);
          lowlink.set(dep, nextIndex);
          nextIndex += 1;
          tarjanStack.push(dep);
          onStack.add(dep);
          callStack.push({ edgeIdx: 0, node: dep });
        } else if (onStack.has(dep)) {
          const curLow = lowlink.get(top.node) ?? Number.POSITIVE_INFINITY;
          const depIdx = indices.get(dep) ?? Number.POSITIVE_INFINITY;

          if (depIdx < curLow) lowlink.set(top.node, depIdx);
        }
      } else {
        if (lowlink.get(top.node) === indices.get(top.node)) {
          const component: TNode[] = [];

          while (tarjanStack.length > 0) {
            const w = tarjanStack.pop();

            if (w === undefined) break;
            onStack.delete(w);
            component.push(w);
            if (w === top.node) break;
          }
          sccs.push(component);
        }

        callStack.pop();
        const parent = callStack.at(-1);

        if (parent) {
          const childLow = lowlink.get(top.node) ?? Number.POSITIVE_INFINITY;
          const parentLow =
            lowlink.get(parent.node) ?? Number.POSITIVE_INFINITY;

          if (childLow < parentLow) lowlink.set(parent.node, childLow);
        }
      }
    }
  }

  // 3. Propagate monotonic labels across condensed DAG in dependency-first order.
  const labels = new Map<TNode, SensitivityLabel>();
  const cycles: Array<readonly TNode[]> = [];

  for (const scc of sccs) {
    if (scc.length === 1) {
      const node = scc[0];

      if (node === undefined) continue;
      const deps = adj.get(node) ?? [];
      const isSelfLoop = deps.includes(node);

      if (isSelfLoop) {
        cycles.push(Object.freeze([node]));
      }

      let label = initialSeed.get(node) ?? lattice.bottom;

      if (hasUnknownDep.has(node)) {
        label = lattice.join(label, unknownDepLabel);
      }
      if (!severed.has(node)) {
        for (const dep of deps) {
          if (dep === node) continue;
          label = lattice.join(label, labels.get(dep) ?? lattice.bottom);
        }
        if (isSelfLoop && cyclePolicy === 'fail-closed') {
          label = lattice.join(label, cycleLabel);
        }
      }
      labels.set(node, label);
      continue;
    }

    const sccSet = new Set<TNode>(scc);

    cycles.push(Object.freeze([...scc]));

    let sccLabel = lattice.bottom;

    for (const node of scc) {
      sccLabel = lattice.join(
        sccLabel,
        initialSeed.get(node) ?? lattice.bottom
      );
      if (hasUnknownDep.has(node)) {
        sccLabel = lattice.join(sccLabel, unknownDepLabel);
      }
      for (const dep of adj.get(node) ?? []) {
        if (sccSet.has(dep)) continue;
        sccLabel = lattice.join(sccLabel, labels.get(dep) ?? lattice.bottom);
      }
    }
    if (cyclePolicy === 'fail-closed') {
      sccLabel = lattice.join(sccLabel, cycleLabel);
    }

    for (const node of scc) {
      labels.set(node, sccLabel);
    }
  }

  return Object.freeze({
    cycles: Object.freeze(cycles),
    labels,
    workCount,
  });
};
