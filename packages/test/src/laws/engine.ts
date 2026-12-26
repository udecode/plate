import type * as Plate from 'platejs';

import { createSeededRandom } from '../arbitrary-schema';
import { type LawHarness, runPairMatrixChecks } from './pair-matrix';
import { runSwarmChecks } from './swarm-checks';
import {
  ALL_KERNEL_LAWS,
  type Doc,
  type Ed,
  type KernelLawActionKind,
  type KernelLawId,
  type KernelLawReport,
  type KernelLawRunOptions,
  type KernelLawStats,
  type KernelLawViolation,
  type PlateLawRuntime,
  canon,
  cloneDoc,
  eq,
  hasPendingMarks,
  leaves,
  msg,
  must,
  okRun,
} from './types';

export {
  ALL_KERNEL_LAWS,
  type KernelLawActionKind,
  type KernelLawId,
  type KernelLawReport,
  type KernelLawRunOptions,
  type KernelLawStats,
  type KernelLawStatus,
  type KernelLawViolation,
  type LawException,
  type PlateLawRuntime,
} from './types';

const BUDGET = Symbol('work-budget');
const IDENTITY_ONLY_SCHEMA_KEYS = new Set(['fingerprint', 'id', 'version']);

function isIdentityOnlySchema(
  schema: Plate.SchemaIdentityConfig | undefined
): boolean {
  if (!schema || typeof schema !== 'object') return false;
  const keys = Object.keys(schema);
  return (
    keys.length > 0 && keys.every((key) => IDENTITY_ONLY_SCHEMA_KEYS.has(key))
  );
}

export async function runKernelLawEngine(
  rt: PlateLawRuntime,
  plugins: readonly Plate.Plugin[],
  options: KernelLawRunOptions = {}
): Promise<KernelLawReport> {
  const t0 = Date.now();
  const contract = rt.readEditorSchemaContract(plugins);
  if (!contract) throw new Error('runKernelLaws: missing EditorSchemaContract');
  const vt = new Set(
    contract.elements.byType.filter((e) => e.behavior.void).map((e) => e.type)
  );
  const exs = options.exceptions ?? [];
  const seed = options.seed ?? 1337;
  const maxW = options.maxOpWorkUnits ?? 50_000;
  const maxV = options.maxViolationsPerLaw ?? 25;
  const rng = createSeededRandom(seed);
  const on = new Set<KernelLawId>(options.laws ?? ALL_KERNEL_LAWS);
  const identityOnlySchema = isIdentityOnlySchema(options.schema);
  if (identityOnlySchema) {
    // Validate identity-only schema once, then omit it on raw-array law editors so createEditor hits RT_CACHE.
    rt.createEditor({ plugins, schema: options.schema });
  }
  const sOpt =
    options.schema && !identityOnlySchema ? { schema: options.schema } : {};
  const rawSugFn = options.createSuggestingPlugins;
  const sugCache = new Map<string, readonly Plate.Plugin[]>();
  const sugFn: KernelLawRunOptions['createSuggestingPlugins'] = rawSugFn
    ? (intent, authorId) => {
        const key = `${intent}:${authorId ?? ''}`;
        let cached = sugCache.get(key);
        if (!cached) {
          cached = rawSugFn(intent, authorId);
          sugCache.set(key, cached);
        }
        return cached;
      }
    : undefined;
  const hasSug = Boolean(sugFn && options.decideSuggestions);
  const st = Object.fromEntries(
    ALL_KERNEL_LAWS.map((id) => [id, [0, 0, 0]])
  ) as Record<KernelLawId, [number, number, number]>;
  const violations: KernelLawViolation[] = [];
  const seen = new Set<string>();
  const applied: Array<KernelLawReport['exceptionsApplied'][number]> = [];
  let [ops, refusalOk] = [0, false];
  let cur: { d: Doc; s: Plate.Selection | null; seed?: number } = {
    d: [],
    s: null,
  };
  const kids = (e: Ed) => rt.childrenGet(e);
  const can = (e: Ed, s = false) => canon(kids(e), s);
  const txt = (ns: Doc) =>
    leaves(ns, vt)
      .map((l) => l.text)
      .join('');
  const mkEd = (doc: Doc, p = plugins, sel?: Plate.Range) =>
    rt.createEditor({
      ...(sel ? { initialSelection: sel } : {}),
      initialValue: cloneDoc(doc) as Plate.Descendant[],
      plugins: p,
      ...sOpt,
    });
  const fail = (law: KernelLawId, act: string, sig: string, detail: string) => {
    const v: KernelLawViolation = {
      action: act,
      detail,
      initialDocument: cur.d,
      law,
      ...(cur.seed !== undefined ? { seed: cur.seed } : {}),
      selection: cur.s,
      signature: sig,
    };
    const m = exs.find((x) => {
      const okS = !x.signatureSuffix || sig.endsWith(x.signatureSuffix);
      return x.law === law && sig.startsWith(x.signaturePrefix) && okS;
    });
    if (m) {
      st[law][1] += 1;
      applied.push({ exception: m, violation: v });
      return;
    }
    const k = `${law}::${sig}`;
    if (seen.has(k) || st[law][2] >= maxV) return;
    seen.add(k);
    st[law][2] += 1;
    violations.push(v);
  };
  const onErr = (law: KernelLawId, op: string, suf: string, e: unknown) => {
    const code =
      e instanceof Error && 'code' in e
        ? String((e as { code: unknown }).code)
        : `${op}-throw`;
    fail(law, op, `${code}:${suf}`, msg(e));
    return false;
  };
  const run = (law: KernelLawId, op: string, suf: string, fn: () => void) => {
    if (!on.has(law)) return true;
    st[law][0] += 1;
    ops += 1;
    try {
      fn();
      return true;
    } catch (error) {
      return onErr(law, op, suf, error);
    }
  };
  const OPS: Record<
    KernelLawActionKind,
    (tx: Plate.Transaction, t: string) => void
  > = {
    deleteBackward: (tx) => tx.run(rt.Delete, { direction: 'backward' }),
    deleteForward: (tx) => tx.run(rt.Delete, { direction: 'forward' }),
    deleteSlice: (tx) => tx.run(rt.DeleteSlice, { direction: 'backward' }),
    insertBreak: (tx) => tx.run(rt.InsertBreak, {}),
    insertText: (tx, text) => tx.run(rt.InsertText, { text }),
    toggleBold: (tx) => tx.run(rt.ToggleMark, { key: 'bold' }),
    txBreakInsert: (tx) => rt.breakInsert(tx),
  };
  const samePath = (a: readonly number[], b: readonly number[]) =>
    a.length === b.length && a.every((v, i) => v === b[i]);
  const sameRange = (
    currentRange: Plate.Range | null,
    target: Plate.Selection | null
  ) =>
    currentRange === target ||
    Boolean(
      currentRange &&
      target &&
      'anchor' in target &&
      'focus' in target &&
      currentRange.anchor.offset === target.anchor.offset &&
      currentRange.focus.offset === target.focus.offset &&
      samePath(currentRange.anchor.path, target.anchor.path) &&
      samePath(currentRange.focus.path, target.focus.path)
    );
  const applyOp = (
    ed: Ed,
    op: KernelLawActionKind,
    s: Plate.Selection,
    t = 'Z'
  ) => {
    if (rt.hasHistory(ed)) rt.historyNewBatch(ed);
    if (!sameRange(rt.selectionGet(ed), s)) {
      ed.tx((tx) => rt.selectionSet(tx, s));
    }
    ed.tx((tx) => OPS[op](tx, t));
  };
  const reopen = (saved: Doc, code = 'reopen') => {
    const rEd = mkEd(saved);
    rEd.state.schema.assertDocument({ children: kids(rEd) });
    eq(canon(saved), can(rEd), code);
  };
  const execOp = (
    ed: Ed,
    op: KernelLawActionKind,
    s: Plate.Selection,
    tag: string
  ) => {
    let w = 0;
    const off = rt.setWorkCounterHook?.((_c, d) => {
      w += d ?? 1;
      if (w > maxW) throw BUDGET;
    });
    try {
      applyOp(ed, op, s);
    } catch (error) {
      if (error === BUDGET && on.has('LAW-TERMINATION')) {
        fail('LAW-TERMINATION', op, `work-budget:${tag}`, `Work ${w}`);
      }
      const d = error === BUDGET ? `Work ${w}` : msg(error);
      run('LAW-REOPEN', op, tag, () => must(false, 'op-throw', d));
      return false;
    } finally {
      off?.();
      if (on.has('LAW-TERMINATION')) {
        st['LAW-TERMINATION'][0] += 1;
        ops += 1;
      }
    }
    return run('LAW-REOPEN', op, tag, () => reopen(kids(ed)));
  };

  let baseSchema: Plate.Editor['state']['schema'] | null = null;
  const decide = (prop: Doc, act: 'accept' | 'reject') => {
    const dEd = mkEd(prop, sugFn!('edit', 'bob'));
    if (hasPendingMarks(kids(dEd))) options.decideSuggestions!(dEd, act);
    const res = kids(dEd);
    if (res.length > 0) {
      baseSchema ??= mkEd(res).state.schema;
      baseSchema.assertDocument({ children: res });
    }
    return res;
  };
  const checkSug = (prop: Doc, acc: string, rej: string, pre: string) => {
    eq(canon(decide(prop, 'accept'), true), acc, `${pre}-accept`);
    eq(canon(decide(prop, 'reject'), true), rej, `${pre}-reject`);
  };
  const undoRedo = (
    ed: Plate.Editor,
    start: string,
    maxU: number,
    tag: string
  ) => {
    const end = can(ed);
    run('LAW-HISTORY-UNDO', 'undo-redo', tag, () => {
      let n = 0;
      let curCan = end;
      for (let u = 0; u < maxU && curCan !== start; u += 1) {
        const prevCan = curCan;
        const prevSel = rt.selectionGet(ed);
        rt.undo(ed);
        n += 1;
        curCan = can(ed);
        if (curCan === prevCan && sameRange(prevSel, rt.selectionGet(ed))) {
          break;
        }
      }
      eq(curCan, start, 'undo-mismatch');
      for (let r = 0; r < n && curCan !== end; r += 1) {
        rt.redo(ed);
        curCan = can(ed);
      }
      eq(curCan, end, 'redo-mismatch');
    });
  };

  const harness: LawHarness = {
    applyOp,
    bumpChecked: (law) => {
      st[law][0] += 1;
      ops += 1;
    },
    can,
    checkSug,
    decide,
    execOp,
    hasSug,
    kids,
    markRefusalOk: () => {
      refusalOk = true;
    },
    mkEd,
    on,
    onErr,
    options,
    plugins,
    reopen,
    rng,
    rt,
    run,
    setCur: (next) => {
      cur = next;
    },
    sugFn,
    txt,
    undoRedo,
    vt,
  };

  const sArb = rt.createEditorArbitrary(contract, {
    maxChildren: 2,
    maxDepth: 1,
  });
  const allowed = new Set(contract.primaryRoot.content.allowedElementTypes);
  const blocks = contract.elements.byType.flatMap((el) => {
    const ok = !el.behavior.inline && (!allowed.size || allowed.has(el.type));
    const gen = ok ? sArb.generateBlock(el.type, 1337) : null;
    if (!gen) return [];
    const emp: Plate.Descendant = { ...gen, children: [{ text: '' }] };
    const list = [
      { label: el.type, node: gen as Plate.Descendant },
      ...(!el.behavior.void && el.content?.allowsText
        ? [{ label: `${el.type}-empty`, node: emp }]
        : []),
    ];
    return list.filter((c) =>
      okRun(() => must(kids(mkEd([c.node])).length > 0, 'e'))
    );
  });
  const hasEdit = (b: { node: Plate.Descendant }) =>
    leaves([b.node], vt).some((l) => l.editable && l.text.length > 0);
  const textBlk =
    blocks.find((b) => b.label === 'paragraph' && hasEdit(b)) ??
    blocks.find(hasEdit);
  if ((options.twoBlockMatrix ?? true) && blocks.length > 0) {
    runPairMatrixChecks(harness, blocks, textBlk);
  }
  const fArb = rt.createEditorArbitrary(contract, {
    maxChildren: 4,
    maxDepth: 3,
  });
  for (let i = 0; i < (options.randomCases ?? 16); i += 1) {
    const cSeed = (seed + i * 7919) >>> 0;
    const doc = fArb.generate(cSeed);
    if (doc.length > 0) await runSwarmChecks(harness, doc, cSeed);
  }

  const probe = blocks[0] ? mkEd([blocks[0].node]) : null;
  const noHtml = !probe || !rt.hasPlugin(probe, 'html') || !rt.htmlSerialize;
  const cap: Partial<Record<KernelLawId, string | false>> = {
    'LAW-CODEC-ROUNDTRIP': noHtml && 'no html',
    'LAW-HISTORY-UNDO': (!probe || !rt.hasHistory(probe)) && 'no history',
    'LAW-MULTI-PEER-SEC': !options.transformSteps && 'no transformSteps',
    'LAW-REFUSAL-INTEGRITY': !rt.createView && 'no createView',
    'LAW-STATIC-PARITY': !options.renderStaticHtml && 'no static html',
    'LAW-SUGGESTING-EQUIV': !hasSug && 'no suggesting',
    'LAW-VIEW-ACL-ISOLATION': (!hasSug || !rt.createView) && 'no view/sug',
  };
  const byLaw = {} as Record<KernelLawId, KernelLawStats>;
  const inconclusiveLaws: KernelLawId[] = [];
  const skippedLaws: KernelLawId[] = [];
  for (const id of ALL_KERNEL_LAWS) {
    const [checked, exceptionsMatched, vCount] = st[id];
    const base = { checked, exceptionsMatched, violations: vCount };
    const miss = cap[id];
    const off = !on.has(id);
    if (off || (!vCount && !checked && miss && !options.laws)) {
      skippedLaws.push(id);
      const reason = off ? 'disabled' : String(miss);
      byLaw[id] = { ...base, reason, status: 'skipped' };
    } else if (vCount > 0 || checked > 0) {
      byLaw[id] = { ...base, status: vCount > 0 ? 'fail' : 'pass' };
    } else {
      const noPos = id === 'LAW-REFUSAL-INTEGRITY' && !refusalOk;
      const reason = noPos ? 'positive control failed' : miss || '0 checks';
      inconclusiveLaws.push(id);
      byLaw[id] = { ...base, reason, status: 'inconclusive' };
    }
  }
  return {
    byLaw,
    durationMs: Date.now() - t0,
    effectiveOperations: ops,
    exceptionsApplied: applied,
    inconclusiveLaws,
    ok: violations.length === 0 && inconclusiveLaws.length === 0,
    skippedLaws,
    totalViolations: violations.length,
    violations,
  };
}
