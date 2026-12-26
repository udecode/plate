import type * as Plate from 'platejs';

import {
  type Doc,
  type Ed,
  type KernelLawActionKind,
  type KernelLawId,
  type KernelLawRunOptions,
  type PlateLawRuntime,
  POPS,
  canon,
  cloneDoc,
  eq,
  hasPendingMarks,
  leaves,
  must,
  okRun,
  selOf,
} from './types';

export interface LawHarness {
  readonly applyOp: (
    ed: Ed,
    op: KernelLawActionKind,
    s: Plate.Selection,
    t?: string
  ) => void;
  readonly bumpChecked: (law: KernelLawId) => void;
  readonly can: (e: Ed, strip?: boolean) => string;
  readonly checkSug: (prop: Doc, acc: string, rej: string, pre: string) => void;
  readonly decide: (prop: Doc, act: 'accept' | 'reject') => Doc;
  readonly execOp: (
    ed: Ed,
    op: KernelLawActionKind,
    s: Plate.Selection,
    tag: string
  ) => boolean;
  readonly hasSug: boolean;
  readonly kids: (e: Ed) => Doc;
  readonly markRefusalOk: () => void;
  readonly mkEd: (
    doc: Doc,
    p?: readonly Plate.Plugin[],
    sel?: Plate.Range
  ) => Plate.Editor;
  readonly on: ReadonlySet<KernelLawId>;
  readonly onErr: (
    law: KernelLawId,
    op: string,
    suf: string,
    e: unknown
  ) => boolean;
  readonly options: KernelLawRunOptions;
  readonly plugins: readonly Plate.Plugin[];
  readonly reopen: (saved: Doc, code?: string) => void;
  readonly rng: () => number;
  readonly rt: PlateLawRuntime;
  readonly run: (
    law: KernelLawId,
    op: string,
    suf: string,
    fn: () => void
  ) => boolean;
  readonly setCur: (cur: {
    d: Doc;
    s: Plate.Selection | null;
    seed?: number;
  }) => void;
  readonly sugFn: KernelLawRunOptions['createSuggestingPlugins'];
  readonly txt: (ns: Doc) => string;
  readonly undoRedo: (
    ed: Plate.Editor,
    start: string,
    maxU: number,
    tag: string
  ) => void;
  readonly vt: ReadonlySet<string>;
}

export function runPairMatrixChecks(
  h: LawHarness,
  blocks: ReadonlyArray<{ label: string; node: Plate.Descendant }>,
  textBlk: { label: string; node: Plate.Descendant } | undefined
) {
  const checkPairOp = (
    doc: Doc,
    docStripCan: string,
    pid: string,
    sL: string,
    sel: Plate.Range,
    act: KernelLawActionKind
  ) => {
    const [tag, pa] = [`${pid}:${sL}:${act}`, `${pid}:${act}`];
    h.setCur({ d: doc, s: sel });
    const ed = h.mkEd(doc, undefined, sel);
    const before = h.can(ed);
    if (!h.execOp(ed, act, sel, tag)) return;
    const k = h.kids(ed);
    const after = canon(k);
    const postSel = h.on.has('LAW-FOLLOWUP-TYPING')
      ? h.rt.selectionGet(ed)
      : null;
    const sameSel = (a: Plate.Range | null, b: Plate.Range | null) =>
      a === b ||
      Boolean(
        a &&
        b &&
        a.anchor.offset === b.anchor.offset &&
        a.focus.offset === b.focus.offset &&
        a.anchor.path.length === b.anchor.path.length &&
        a.focus.path.length === b.focus.path.length &&
        a.anchor.path.every((v, i) => v === b.anchor.path[i]) &&
        a.focus.path.every((v, i) => v === b.focus.path[i])
      );
    if (
      h.on.has('LAW-SAME-INTENT') &&
      (act === 'deleteBackward' || act === 'deleteForward')
    ) {
      const dir = act === 'deleteBackward' ? 'backward' : 'forward';
      h.run('LAW-SAME-INTENT', act, `${pid}:${sL}:${dir}`, () => {
        const atEd = h.mkEd(doc, undefined, sel);
        const at = h.rt.selectionGet(atEd) ?? undefined;
        atEd.tx((tx) => tx.run(h.rt.Delete, { at, direction: dir }));
        eq(h.can(atEd), after, 'same-intent-delete-at');
      });
    }
    if (
      h.on.has('LAW-SAME-INTENT') &&
      act === 'insertBreak' &&
      sL === 'b0-mid-expanded'
    ) {
      h.run('LAW-SAME-INTENT', 'txBreakInsert', pid, () => {
        const dTx = h.mkEd(doc, undefined, sel);
        h.applyOp(dTx, 'txBreakInsert', sel);
        const dCan = h.can(dTx);
        must(dCan !== before, 'same-intent-tx-break-noop');
        if (!h.hasSug) return;
        const sTx = h.mkEd(doc, h.sugFn!('propose', 'bob'), sel);
        h.applyOp(sTx, 'txBreakInsert', sel);
        h.checkSug(
          h.kids(sTx),
          h.can(dTx, true),
          docStripCan,
          'same-intent-tx-break'
        );
      });
    }
    if (after !== before && h.rt.hasHistory(ed)) {
      h.undoRedo(ed, before, 1, pa);
    }
    if (
      h.on.has('LAW-FOLLOWUP-TYPING') &&
      leaves(k, h.vt).some((l) => l.editable)
    ) {
      h.run('LAW-FOLLOWUP-TYPING', act, pa, () => {
        const canReuseEd =
          h.can(ed) === after && sameSel(h.rt.selectionGet(ed), postSel);
        let fEd: Plate.Editor;
        if (canReuseEd) {
          fEd = ed;
        } else {
          fEd = h.mkEd(doc, undefined, sel);
          h.applyOp(fEd, act, sel);
        }
        const fSel = h.rt.selectionGet(fEd);
        must(fSel !== null, 'followup-null-selection');
        const pL = leaves(h.kids(fEd), h.vt);
        const pT = pL.map((l) => l.text).join('');
        const ak = fSel.anchor.path.join(',');
        const hitL = pL.find((l) => {
          const lp = l.path.join(',');
          return lp === ak || lp.startsWith(`${ak},`);
        });
        const onV = hitL?.editable === false;
        fEd.tx((tx) => tx.run(h.rt.InsertText, { text: 'q' }));
        const nT = h.txt(h.kids(fEd));
        const okQ = nT.split('q').length > pT.split('q').length;
        must(nT.length >= pT.length && (onV || okQ), 'followup-dropped');
      });
    }
    if (h.hasSug && h.on.has('LAW-SUGGESTING-EQUIV')) {
      h.run('LAW-SUGGESTING-EQUIV', act, tag, () => {
        const sEd = h.mkEd(doc, h.sugFn!('propose', 'bob'), sel);
        h.applyOp(sEd, act, sel);
        const prop = h.kids(sEd);
        const noop = canon(prop) === before && after === before;
        if (!(noop && !hasPendingMarks(prop))) {
          h.checkSug(prop, canon(k, true), docStripCan, 'suggest');
        }
      });
    }
  };

  const pairs = blocks.flatMap((a) => blocks.map((b) => [a, b] as const));
  const list = h.options.maxPairs ? pairs.slice(0, h.options.maxPairs) : pairs;
  for (const [a, b] of list) {
    const raw = [cloneDoc(a.node), cloneDoc(b.node)];
    let probe: Plate.Editor | undefined;
    const init = () => {
      probe = h.mkEd(raw);
      probe.tx((tx) => h.rt.valueRepair(tx));
    };
    if (!okRun(init) || !probe) continue;
    const doc = cloneDoc(h.kids(probe));
    const docStripCan = canon(doc, true);
    const lvs = leaves(doc, h.vt);
    const b0 = lvs.filter((l) => l.path[0] === 0);
    const b1 = lvs.filter((l) => l.path[0] === 1);
    const [f0, f1, s0, s1] = [b0[0], b0.at(-1), b1[0], b1.at(-1)];
    if (!f0 || !f1 || !s0 || !s1) continue;
    const pid = `${a.label}+${b.label}`;
    const wSel = selOf(f0.path, 0, s1.path, s1.text.length);
    h.setCur({ d: doc, s: wSel });
    h.execOp(
      h.mkEd(doc, undefined, wSel),
      'deleteSlice',
      wSel,
      `deleteSlice:${pid}`
    );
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
      for (const act of POPS) checkPairOp(doc, docStripCan, pid, l, s, act);
    }
    const editEnd = b0.findLast((l) => l.editable);
    if (textBlk && editEnd && h.on.has('LAW-LOCALITY')) {
      const bSel = selOf(editEnd.path, editEnd.text.length);
      const pPath = [editEnd.path[0] + 1, ...editEnd.path.slice(1)];
      const pSel = selOf(pPath, editEnd.text.length);
      h.setCur({ d: doc, s: bSel });
      h.run('LAW-LOCALITY', 'insertText', pid, () => {
        const bEd = h.mkEd(doc, undefined, bSel);
        const pEd = h.mkEd(
          [cloneDoc(textBlk.node), ...cloneDoc(doc)],
          undefined,
          pSel
        );
        const pre = h.can(bEd);
        h.applyOp(bEd, 'insertText', bSel);
        h.applyOp(pEd, 'insertText', pSel);
        const post = h.can(bEd);
        must(post !== pre, 'locality-noop');
        eq(post, canon(h.kids(pEd).slice(1)), 'locality');
      });
    }
  }
}
