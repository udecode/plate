import type * as Plate from 'platejs';
import type { EditorSchemaContract } from 'platejs/compiler';

import type { createEditorArbitrary } from '../arbitrary';
import { createSeededRandom } from '../arbitrary-schema';

export const ALL_KERNEL_LAWS = Object.freeze([
  'LAW-REOPEN',
  'LAW-TERMINATION',
  'LAW-SUGGESTING-EQUIV',
  'LAW-SAME-INTENT',
  'LAW-HISTORY-UNDO',
  'LAW-LOCALITY',
  'LAW-REFUSAL-INTEGRITY',
  'LAW-MULTI-PEER-SEC',
  'LAW-VIEW-ACL-ISOLATION',
  'LAW-CODEC-ROUNDTRIP',
  'LAW-STATIC-PARITY',
  'LAW-FOLLOWUP-TYPING',
] as const);

export type KernelLawId = (typeof ALL_KERNEL_LAWS)[number];
export type KernelLawStatus = 'fail' | 'inconclusive' | 'pass' | 'skipped';
type Doc = readonly Plate.Descendant[];
type Ed = Plate.Editor | Plate.EditorView;
type Leaf = { editable: boolean; path: number[]; text: string };
type HtmlOut = Promise<{ data: string }> | { data: string };
type OtOut = { aPrime: readonly Plate.Step[]; bPrime: readonly Plate.Step[] };
const SOPS = [
  'deleteForward',
  'deleteBackward',
  'insertText',
  'insertBreak',
  'toggleBold',
] as const;
const POPS = SOPS.slice(0, 4);
export type KernelLawActionKind =
  | (typeof SOPS)[number]
  | 'deleteSlice'
  | 'txBreakInsert';

export interface LawException {
  readonly expiresNote?: string;
  readonly law: KernelLawId;
  readonly owner: string;
  readonly reason: string;
  readonly signaturePrefix: string;
  readonly signatureSuffix?: string;
}
export interface KernelLawViolation {
  readonly action: string;
  readonly detail: string;
  readonly initialDocument: Doc;
  readonly law: KernelLawId;
  readonly seed?: number;
  readonly selection: Plate.Selection | null;
  readonly signature: string;
}
export interface KernelLawStats {
  readonly checked: number;
  readonly exceptionsMatched: number;
  readonly reason?: string;
  readonly status: KernelLawStatus;
  readonly violations: number;
}
export interface KernelLawReport {
  readonly byLaw: Readonly<Record<KernelLawId, KernelLawStats>>;
  readonly durationMs: number;
  readonly effectiveOperations: number;
  readonly exceptionsApplied: ReadonlyArray<{
    exception: LawException;
    violation: KernelLawViolation;
  }>;
  readonly inconclusiveLaws: readonly KernelLawId[];
  readonly ok: boolean;
  readonly skippedLaws: readonly KernelLawId[];
  readonly totalViolations: number;
  readonly violations: readonly KernelLawViolation[];
}
export interface KernelLawRunOptions {
  readonly createSuggestingPlugins?: (
    intent: 'edit' | 'propose',
    authorId?: string
  ) => readonly Plate.Plugin[];
  readonly decideSuggestions?: (
    ed: Plate.Editor,
    a: 'accept' | 'reject'
  ) => void;
  readonly exceptions?: readonly LawException[];
  readonly laws?: readonly KernelLawId[];
  readonly maxOpWorkUnits?: number;
  readonly maxPairs?: number;
  readonly maxViolationsPerLaw?: number;
  readonly randomCases?: number;
  readonly randomSteps?: number;
  readonly renderStaticHtml?: (
    src: Plate.DocumentValue | Plate.Editor,
    opts?: Pick<Plate.CreateEditorOptions, 'plugins' | 'schema'>
  ) => HtmlOut;
  readonly schema?: Plate.SchemaIdentityConfig;
  readonly seed?: number;
  readonly transformSteps?: (
    a: readonly Plate.Step[],
    b: readonly Plate.Step[],
    tie: boolean
  ) => OtOut;
  readonly twoBlockMatrix?: boolean;
}
export type PlateLawRuntime = typeof Plate & {
  createEditorArbitrary: typeof createEditorArbitrary;
  readEditorSchemaContract: (
    p: readonly Plate.Plugin[]
  ) => EditorSchemaContract | null;
};

const BUDGET = Symbol('work-budget');
const ENT_K = ['amp', 'lt', 'gt', 'quot', '#39', '#x27', 'nbsp'];
const ENT_V = ['&', '<', '>', '"', "'", "'", ' '];
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
function must(ok: boolean, code: string, detail = code): asserts ok {
  if (!ok) throw Object.assign(new Error(detail), { code });
}
const eq = (a: unknown, b: unknown, code: string) => must(a === b, code);
const okRun = (fn: () => void) => {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
};
const selOf = (p: number[], o: number, fp = p, fo = o): Plate.Range => ({
  anchor: { offset: o, path: p },
  focus: { offset: fo, path: fp },
});
const isPend = (m: unknown) => {
  const k = typeof m === 'object' && m ? (m as { kind?: unknown }).kind : null;
  return k !== null && k !== 'held' && k !== 'reserve';
};
const fmt = (n: Record<string, unknown>) => JSON.stringify({ ...n, text: '' });
function stripKeys(val: unknown, strip = false): unknown {
  if (Array.isArray(val)) {
    const out: unknown[] = [];
    for (const raw of val) {
      const it = stripKeys(raw, strip);
      const a = strip ? (out.at(-1) as Record<string, unknown>) : undefined;
      const b = it as Record<string, unknown> | undefined;
      if (
        a &&
        b &&
        typeof a.text === 'string' &&
        typeof b.text === 'string' &&
        fmt(a) === fmt(b)
      ) {
        a.text += b.text;
      } else out.push(it);
    }
    return out;
  }
  if (!val || typeof val !== 'object') return val;
  const rec = val as Record<string, unknown>;
  if (strip && rec.text === '') {
    const hasA = Array.isArray(rec.authored) && rec.authored.some(isPend);
    if (!hasA) return { text: '' };
  }
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(rec).sort()) {
    const v = rec[k];
    if (k === 'id' || v === undefined) continue;
    if (strip && k === 'authored' && Array.isArray(v)) {
      const kept = v.filter(isPend);
      if (kept.length > 0) out[k] = stripKeys(kept, strip);
    } else out[k] = stripKeys(v, strip);
  }
  return out;
}
const canon = (v: unknown, strip = false) =>
  JSON.stringify(stripKeys(v, strip));

function leaves(
  ns: Doc,
  vt: ReadonlySet<string>,
  p: number[] = [],
  v = false
): Leaf[] {
  return ns.flatMap((n, i) => {
    const path = [...p, i];
    if ('text' in n && typeof n.text === 'string') {
      return [{ editable: !v, path, text: n.text }];
    }
    if (!('children' in n) || !Array.isArray(n.children)) return [];
    const iv =
      v ||
      ('type' in n && vt.has(String(n.type))) ||
      ('locked' in n && Boolean(n.locked));
    return leaves(n.children, vt, path, iv);
  });
}

function marks(ns: readonly unknown[]): Array<{ a?: string; c: string }> {
  return ns.flatMap((n) => {
    if (!n || typeof n !== 'object') return [];
    const r = n as Record<string, unknown>;
    const own = (Array.isArray(r.authored) ? r.authored : []).flatMap((m) => {
      const rec = m as { author?: unknown; change?: unknown };
      const c = typeof rec.change === 'string' ? rec.change : '';
      return c && !c.startsWith('~edit:') && isPend(m)
        ? [typeof rec.author === 'string' ? { a: rec.author, c } : { c }]
        : [];
    });
    return [...own, ...(Array.isArray(r.children) ? marks(r.children) : [])];
  });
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
  const sOpt = options.schema ? { schema: options.schema } : {};
  const sugFn = options.createSuggestingPlugins;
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
      initialValue: structuredClone(doc) as Plate.Descendant[],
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
  const applyOp = (
    ed: Ed,
    op: KernelLawActionKind,
    s: Plate.Selection,
    t = 'Z'
  ) => {
    if (rt.hasHistory(ed)) rt.historyNewBatch(ed);
    ed.tx((tx) => rt.selectionSet(tx, s));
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
  const decide = (prop: Doc, act: 'accept' | 'reject') => {
    const dEd = mkEd(prop, sugFn!('edit', 'bob'));
    if (marks(kids(dEd)).length > 0) options.decideSuggestions!(dEd, act);
    const res = kids(dEd);
    if (res.length > 0) {
      mkEd(res).state.schema.assertDocument({ children: res });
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
      for (let u = 0; u < maxU && can(ed) !== start; u += 1) {
        const [pC, pS] = [can(ed), JSON.stringify(rt.selectionGet(ed))];
        rt.undo(ed);
        n += 1;
        if (can(ed) === pC && JSON.stringify(rt.selectionGet(ed)) === pS) break;
      }
      eq(can(ed), start, 'undo-mismatch');
      for (let r = 0; r < n && can(ed) !== end; r += 1) rt.redo(ed);
      eq(can(ed), end, 'redo-mismatch');
    });
  };

  const checkPairOp = (
    doc: Doc,
    pid: string,
    sL: string,
    sel: Plate.Range,
    act: KernelLawActionKind
  ) => {
    const [tag, pa] = [`${pid}:${sL}:${act}`, `${pid}:${act}`];
    cur = { d: doc, s: sel };
    const ed = mkEd(doc);
    const before = can(ed);
    if (!execOp(ed, act, sel, tag)) return;
    const k = kids(ed);
    const after = canon(k);
    if (act === 'deleteBackward' || act === 'deleteForward') {
      const dir = act === 'deleteBackward' ? 'backward' : 'forward';
      run('LAW-SAME-INTENT', act, `${pid}:${sL}:${dir}`, () => {
        const atEd = mkEd(doc);
        atEd.tx((tx) => rt.selectionSet(tx, sel));
        const at = rt.selectionGet(atEd) ?? undefined;
        atEd.tx((tx) => tx.run(rt.Delete, { at, direction: dir }));
        eq(can(atEd), after, 'same-intent-delete-at');
      });
    }
    if (act === 'insertBreak' && sL === 'b0-mid-expanded') {
      run('LAW-SAME-INTENT', 'txBreakInsert', pid, () => {
        const dTx = mkEd(doc);
        applyOp(dTx, 'txBreakInsert', sel);
        const dCan = can(dTx);
        must(dCan !== before, 'same-intent-tx-break-noop');
        if (!hasSug) return;
        const sTx = mkEd(doc, sugFn!('propose', 'bob'));
        applyOp(sTx, 'txBreakInsert', sel);
        const [dAcc, dRej] = [can(dTx, true), canon(doc, true)];
        checkSug(kids(sTx), dAcc, dRej, 'same-intent-tx-break');
      });
    }
    if (after !== before && rt.hasHistory(ed)) undoRedo(ed, before, 1, pa);
    if (leaves(k, vt).some((l) => l.editable)) {
      run('LAW-FOLLOWUP-TYPING', act, pa, () => {
        const fEd = mkEd(doc);
        applyOp(fEd, act, sel);
        const fSel = rt.selectionGet(fEd);
        must(fSel !== null, 'followup-null-selection');
        const pL = leaves(kids(fEd), vt);
        const pT = pL.map((l) => l.text).join('');
        const ak = fSel.anchor.path.join(',');
        const hitL = pL.find((l) => {
          const lp = l.path.join(',');
          return lp === ak || lp.startsWith(`${ak},`);
        });
        const onV = hitL?.editable === false;
        fEd.tx((tx) => tx.run(rt.InsertText, { text: 'q' }));
        const nT = txt(kids(fEd));
        const okQ = nT.split('q').length > pT.split('q').length;
        must(nT.length >= pT.length && (onV || okQ), 'followup-dropped');
      });
    }
    if (hasSug) {
      run('LAW-SUGGESTING-EQUIV', act, tag, () => {
        const sEd = mkEd(doc, sugFn!('propose', 'bob'));
        applyOp(sEd, act, sel);
        const prop = kids(sEd);
        const noop = canon(prop) === before && after === before;
        if (!(noop && marks(prop).length === 0)) {
          checkSug(prop, canon(k, true), canon(doc, true), 'suggest');
        }
      });
    }
  };

  const checkSwarm = async (doc: Doc, cSeed: number) => {
    const cs = String(cSeed);
    cur = { d: doc, s: null, seed: cSeed };
    let ed: Plate.Editor;
    try {
      ed = mkEd(doc);
      ed.tx((tx) => rt.valueRepair(tx));
    } catch (error) {
      run('LAW-REOPEN', 'init', cs, () =>
        must(false, 'swarm-init', msg(error))
      );
      return;
    }
    const norm = structuredClone(kids(ed));
    const startCan = canon(norm);
    const editL = leaves(norm, vt).filter((l) => l.editable);
    const fE = editL[0];
    if (on.has('LAW-REFUSAL-INTEGRITY') && rt.createView && fE) {
      const sel = selOf(fE.path, 0);
      cur = { d: doc, s: sel, seed: cSeed };
      const ctrl = mkEd(norm, plugins, sel);
      const rw = rt.createView(ctrl, { readOnly: false });
      const ok = okRun(() => applyOp(rw, 'insertText', sel));
      if (ok && can(ctrl) !== startCan) {
        refusalOk = true;
        run('LAW-REFUSAL-INTEGRITY', 'readOnly-edit', cs, () => {
          const roEd = mkEd(norm, plugins, sel);
          const roV = rt.createView(roEd, { readOnly: true });
          okRun(() => applyOp(roV, 'insertText', sel));
          okRun(() => applyOp(roV, 'deleteBackward', sel));
          eq(can(roEd), startCan, 'readonly-mutated');
        });
      }
    }
    if (hasSug && rt.createView && fE) {
      const sel = selOf(fE.path, 0);
      cur = { d: doc, s: sel, seed: cSeed };
      run('LAW-VIEW-ACL-ISOLATION', 'proposeOnly', cs, () => {
        const vEd = mkEd(norm, sugFn!('edit', 'owner'));
        const accV = rt.createView(vEd, { authored: { preview: 'accepted' } });
        const propV = rt.createView(vEd, {
          authorId: 'viewer-a',
          writePolicy: 'propose-only',
        });
        const [preS, preA] = [can(vEd), can(accV)];
        applyOp(propV, 'insertText', sel);
        const afterS = kids(vEd);
        const ms = marks(afterS);
        must(canon(afterS) !== preS && ms.length > 0, 'view-acl-noop');
        eq(can(accV), preA, 'view-acl-accepted-leak');
        must(
          ms.every((m) => m.a === 'viewer-a'),
          'view-acl-wrong-author'
        );
        const rej = canon(decide(afterS, 'reject'), true);
        eq(rej, canon(norm, true), 'view-acl-leak');
        const preW = can(vEd);
        okRun(() => applyOp(accV, 'insertText', sel));
        const kept = can(vEd) === preW && can(accV) === preA;
        must(kept, 'view-acl-preview-mutated');
      });
    }
    if (options.transformSteps && fE) {
      const [selA, last] = [selOf(fE.path, 0), editL.at(-1)!];
      const selB = selOf(last.path, last.text.length);
      cur = { d: doc, s: selA, seed: cSeed };
      run('LAW-MULTI-PEER-SEC', 'ot-converge', cs, () => {
        const [edA, edB] = [mkEd(norm), mkEd(norm)];
        applyOp(edA, 'insertText', selA, 'A');
        applyOp(edB, 'insertText', selB, 'B');
        const sA = rt.lastCommitGet(edA)?.steps ?? [];
        const sB = rt.lastCommitGet(edB)?.steps ?? [];
        must(sA.length > 0 && sB.length > 0, 'sec-noop');
        const { aPrime, bPrime } = options.transformSteps!(sA, sB, true);
        const cA = rt.applyStepsToValue(rt.valueGet(edA), bPrime).children;
        const cB = rt.applyStepsToValue(rt.valueGet(edB), aPrime).children;
        eq(canon(cA), canon(cB), 'sec-diverge');
        const [bT, cT] = [txt(norm), txt(cA)];
        const okA = cT.split('A').length > bT.split('A').length;
        const okB = cT.split('B').length > bT.split('B').length;
        must(okA && okB, 'sec-edit-lost');
        reopen(cA, 'sec-reopen');
      });
    }
    if (rt.hasPlugin(ed, 'html') && rt.htmlSerialize && rt.htmlDeserialize) {
      cur = { d: doc, s: null, seed: cSeed };
      run('LAW-CODEC-ROUNDTRIP', 'html-roundtrip', cs, () => {
        const ser = (e: Plate.Editor) =>
          rt.htmlSerialize(e, { lossPolicy: 'allow' });
        const r1 = ser(ed);
        must(r1.ok, 'html-serialize1-failed');
        const p1 = rt.htmlDeserialize(ed, r1.data);
        must(p1.length > 0, 'html-deserialize-empty');
        const ed2 = mkEd(p1);
        const r2 = ser(ed2);
        must(r2.ok, 'html-serialize2-failed');
        if (r1.data === r2.data) return;
        const isLossy = (d: object) => 'impact' in d && d.impact === 'lossy';
        must(r1.diagnostics.some(isLossy), 'html-idempotence');
        const p2 = rt.htmlDeserialize(ed2, r2.data);
        const r3 = p2.length > 0 ? ser(mkEd(p2)) : null;
        must(Boolean(r3?.ok && r3.data === r2.data), 'html-idempotence');
      });
    }
    if (on.has('LAW-STATIC-PARITY') && options.renderStaticHtml) {
      cur = { d: doc, s: null, seed: cSeed };
      st['LAW-STATIC-PARITY'][0] += 1;
      ops += 1;
      try {
        const live = await options.renderStaticHtml(ed);
        const dDoc = { children: structuredClone(norm) };
        const det = await options.renderStaticHtml(dDoc, { plugins, ...sOpt });
        must(live.data.trim().length > 0, 'static-empty');
        eq(det.data, live.data, 'static-detached-live-parity');
        const ent = (_: string, k: string) => ENT_V[ENT_K.indexOf(k)] ?? '';
        const noTags = live.data.replace(/<[^>]+>/gu, ' ');
        const dec = noTags
          .replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/gu, ent)
          .replace(/\s+/gu, ' ');
        let at = 0;
        for (const l of leaves(kids(ed), vt)) {
          const tok = l.text.replace(/\s+/gu, ' ').trim();
          if (!tok) continue;
          const idx = dec.indexOf(tok, at);
          must(idx !== -1, 'static-text-dropped');
          at = idx + tok.length;
        }
      } catch (error) {
        onErr('LAW-STATIC-PARITY', 'static-html', cs, error);
      }
    }
    let muts = 0;
    for (let s = 0; s < (options.randomSteps ?? 10); s += 1) {
      const curL = leaves(kids(ed), vt);
      if (curL.length === 0) break;
      const leaf = curL[Math.floor(rng() * curL.length)];
      const act = SOPS[Math.floor(rng() * SOPS.length)];
      const off = Math.floor(rng() * (leaf.text.length + 1));
      const full = act === 'toggleBold' && leaf.text.length > 0;
      const sel = full
        ? selOf(leaf.path, 0, leaf.path, leaf.text.length)
        : selOf(leaf.path, off);
      cur = { d: doc, s: sel, seed: cSeed };
      const pre = can(ed);
      if (!execOp(ed, act, sel, `swarm:${cs}:${s}:${act}`)) break;
      if (can(ed) !== pre) muts += 1;
    }
    if (muts > 0 && rt.hasHistory(ed)) {
      cur = { d: doc, s: null, seed: cSeed };
      undoRedo(ed, startCan, muts * 3 + 4, cs);
    }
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
    const pairs = blocks.flatMap((a) => blocks.map((b) => [a, b] as const));
    const list = options.maxPairs ? pairs.slice(0, options.maxPairs) : pairs;
    for (const [a, b] of list) {
      const raw = [structuredClone(a.node), structuredClone(b.node)];
      let probe: Plate.Editor | undefined;
      const init = () => {
        probe = mkEd(raw);
        probe.tx((tx) => rt.valueRepair(tx));
      };
      if (!okRun(init) || !probe) continue;
      const doc = structuredClone(kids(probe));
      const lvs = leaves(doc, vt);
      const b0 = lvs.filter((l) => l.path[0] === 0);
      const b1 = lvs.filter((l) => l.path[0] === 1);
      const [f0, f1, s0, s1] = [b0[0], b0.at(-1), b1[0], b1.at(-1)];
      if (!f0 || !f1 || !s0 || !s1) continue;
      const pid = `${a.label}+${b.label}`;
      const wSel = selOf(f0.path, 0, s1.path, s1.text.length);
      cur = { d: doc, s: wSel };
      execOp(mkEd(doc), 'deleteSlice', wSel, `deleteSlice:${pid}`);
      const sels: Array<[string, Plate.Range]> = [
        ['b0-end', selOf(f1.path, f1.text.length)],
        ['b1-start', selOf(s0.path, 0)],
        ...(f1.editable && f1.text.length >= 2
          ? [
              ['b0-mid-expanded', selOf(f1.path, 0, f1.path, 2)] as [
                string,
                Plate.Range,
              ],
            ]
          : []),
      ];
      for (const [l, s] of sels) {
        for (const act of POPS) checkPairOp(doc, pid, l, s, act);
      }
      const editEnd = b0.findLast((l) => l.editable);
      if (textBlk && editEnd) {
        const bSel = selOf(editEnd.path, editEnd.text.length);
        const pPath = [editEnd.path[0] + 1, ...editEnd.path.slice(1)];
        const pSel = selOf(pPath, editEnd.text.length);
        cur = { d: doc, s: bSel };
        run('LAW-LOCALITY', 'insertText', pid, () => {
          const bEd = mkEd(doc);
          const pEd = mkEd([
            structuredClone(textBlk.node),
            ...structuredClone(doc),
          ]);
          const pre = can(bEd);
          applyOp(bEd, 'insertText', bSel);
          applyOp(pEd, 'insertText', pSel);
          const post = can(bEd);
          must(post !== pre, 'locality-noop');
          eq(post, canon(kids(pEd).slice(1)), 'locality');
        });
      }
    }
  }
  const fArb = rt.createEditorArbitrary(contract, {
    maxChildren: 4,
    maxDepth: 3,
  });
  for (let i = 0; i < (options.randomCases ?? 16); i += 1) {
    const cSeed = (seed + i * 7919) >>> 0;
    const doc = fArb.generate(cSeed);
    if (doc.length > 0) await checkSwarm(doc, cSeed);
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
