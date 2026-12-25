import type * as Plate from 'platejs';

import type { LawHarness } from './pair-matrix';
import {
  type Doc,
  ENT_K,
  ENT_V,
  SOPS,
  canon,
  eq,
  leaves,
  marks,
  msg,
  must,
  okRun,
  selOf,
} from './types';

export async function runSwarmChecks(h: LawHarness, doc: Doc, cSeed: number) {
  const cs = String(cSeed);
  h.setCur({ d: doc, s: null, seed: cSeed });
  let ed: Plate.Editor;
  try {
    ed = h.mkEd(doc);
    ed.tx((tx) => h.rt.valueRepair(tx));
  } catch (error) {
    h.run('LAW-REOPEN', 'init', cs, () =>
      must(false, 'swarm-init', msg(error))
    );
    return;
  }
  const norm = structuredClone(h.kids(ed));
  const startCan = canon(norm);
  const editL = leaves(norm, h.vt).filter((l) => l.editable);
  const fE = editL[0];
  if (h.on.has('LAW-REFUSAL-INTEGRITY') && h.rt.createView && fE) {
    const sel = selOf(fE.path, 0);
    h.setCur({ d: doc, s: sel, seed: cSeed });
    const ctrl = h.mkEd(norm, h.plugins, sel);
    const rw = h.rt.createView(ctrl, { readOnly: false });
    const ok = okRun(() => h.applyOp(rw, 'insertText', sel));
    if (ok && h.can(ctrl) !== startCan) {
      h.markRefusalOk();
      h.run('LAW-REFUSAL-INTEGRITY', 'readOnly-edit', cs, () => {
        const roEd = h.mkEd(norm, h.plugins, sel);
        const roV = h.rt.createView(roEd, { readOnly: true });
        okRun(() => h.applyOp(roV, 'insertText', sel));
        okRun(() => h.applyOp(roV, 'deleteBackward', sel));
        eq(h.can(roEd), startCan, 'readonly-mutated');
      });
    }
  }
  if (h.hasSug && h.rt.createView && fE && h.on.has('LAW-VIEW-ACL-ISOLATION')) {
    const sel = selOf(fE.path, 0);
    h.setCur({ d: doc, s: sel, seed: cSeed });
    h.run('LAW-VIEW-ACL-ISOLATION', 'proposeOnly', cs, () => {
      const vEd = h.mkEd(norm, h.sugFn!('edit', 'owner'));
      const accV = h.rt.createView(vEd, { authored: { preview: 'accepted' } });
      const propV = h.rt.createView(vEd, {
        authorId: 'viewer-a',
        writePolicy: 'propose-only',
      });
      const [preS, preA] = [h.can(vEd), h.can(accV)];
      h.applyOp(propV, 'insertText', sel);
      const afterS = h.kids(vEd);
      const ms = marks(afterS);
      must(canon(afterS) !== preS && ms.length > 0, 'view-acl-noop');
      eq(h.can(accV), preA, 'view-acl-accepted-leak');
      must(
        ms.every((m) => m.a === 'viewer-a'),
        'view-acl-wrong-author'
      );
      const rej = canon(h.decide(afterS, 'reject'), true);
      eq(rej, canon(norm, true), 'view-acl-leak');
      const preW = h.can(vEd);
      okRun(() => h.applyOp(accV, 'insertText', sel));
      const kept = h.can(vEd) === preW && h.can(accV) === preA;
      must(kept, 'view-acl-preview-mutated');
    });
  }
  if (h.options.transformSteps && fE && h.on.has('LAW-MULTI-PEER-SEC')) {
    const [selA, last] = [selOf(fE.path, 0), editL.at(-1)!];
    const selB = selOf(last.path, last.text.length);
    h.setCur({ d: doc, s: selA, seed: cSeed });
    h.run('LAW-MULTI-PEER-SEC', 'ot-converge', cs, () => {
      const [edA, edB] = [h.mkEd(norm), h.mkEd(norm)];
      h.applyOp(edA, 'insertText', selA, 'A');
      h.applyOp(edB, 'insertText', selB, 'B');
      const sA = h.rt.lastCommitGet(edA)?.steps ?? [];
      const sB = h.rt.lastCommitGet(edB)?.steps ?? [];
      must(sA.length > 0 && sB.length > 0, 'sec-noop');
      const { aPrime, bPrime } = h.options.transformSteps!(sA, sB, true);
      const cA = h.rt.applyStepsToValue(h.rt.valueGet(edA), bPrime).children;
      const cB = h.rt.applyStepsToValue(h.rt.valueGet(edB), aPrime).children;
      eq(canon(cA), canon(cB), 'sec-diverge');
      const [bT, cT] = [h.txt(norm), h.txt(cA)];
      const okA = cT.split('A').length > bT.split('A').length;
      const okB = cT.split('B').length > bT.split('B').length;
      must(okA && okB, 'sec-edit-lost');
      h.reopen(cA, 'sec-reopen');
    });
  }
  if (
    h.on.has('LAW-CODEC-ROUNDTRIP') &&
    h.rt.hasPlugin(ed, 'html') &&
    h.rt.htmlSerialize &&
    h.rt.htmlDeserialize
  ) {
    h.setCur({ d: doc, s: null, seed: cSeed });
    h.run('LAW-CODEC-ROUNDTRIP', 'html-roundtrip', cs, () => {
      const ser = (e: Plate.Editor) =>
        h.rt.htmlSerialize(e, { lossPolicy: 'allow' });
      const r1 = ser(ed);
      must(r1.ok, 'html-serialize1-failed');
      const p1 = h.rt.htmlDeserialize(ed, r1.data);
      must(p1.length > 0, 'html-deserialize-empty');
      const ed2 = h.mkEd(p1);
      const r2 = ser(ed2);
      must(r2.ok, 'html-serialize2-failed');
      if (r1.data === r2.data) return;
      const isLossy = (d: object) => 'impact' in d && d.impact === 'lossy';
      must(r1.diagnostics.some(isLossy), 'html-idempotence');
      const p2 = h.rt.htmlDeserialize(ed2, r2.data);
      const r3 = p2.length > 0 ? ser(h.mkEd(p2)) : null;
      must(Boolean(r3?.ok && r3.data === r2.data), 'html-idempotence');
    });
  }
  if (h.on.has('LAW-STATIC-PARITY') && h.options.renderStaticHtml) {
    h.setCur({ d: doc, s: null, seed: cSeed });
    h.bumpChecked('LAW-STATIC-PARITY');
    try {
      const live = await h.options.renderStaticHtml(ed);
      const dDoc = { children: structuredClone(norm) };
      const det = await h.options.renderStaticHtml(dDoc, {
        plugins: h.plugins,
        ...(h.options.schema ? { schema: h.options.schema } : {}),
      });
      must(live.data.trim().length > 0, 'static-empty');
      eq(det.data, live.data, 'static-detached-live-parity');
      const ent = (_: string, k: string) => ENT_V[ENT_K.indexOf(k)] ?? '';
      const noTags = live.data.replace(/<[^>]+>/gu, ' ');
      const dec = noTags
        .replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/gu, ent)
        .replace(/\s+/gu, ' ');
      let at = 0;
      for (const l of leaves(h.kids(ed), h.vt)) {
        const tok = l.text.replace(/\s+/gu, ' ').trim();
        if (!tok) continue;
        const idx = dec.indexOf(tok, at);
        must(idx !== -1, 'static-text-dropped');
        at = idx + tok.length;
      }
    } catch (error) {
      h.onErr('LAW-STATIC-PARITY', 'static-html', cs, error);
    }
  }
  let muts = 0;
  for (let s = 0; s < (h.options.randomSteps ?? 10); s += 1) {
    const curL = leaves(h.kids(ed), h.vt);
    if (curL.length === 0) break;
    const leaf = curL[Math.floor(h.rng() * curL.length)];
    const act = SOPS[Math.floor(h.rng() * SOPS.length)];
    const off = Math.floor(h.rng() * (leaf.text.length + 1));
    const full = act === 'toggleBold' && leaf.text.length > 0;
    const sel = full
      ? selOf(leaf.path, 0, leaf.path, leaf.text.length)
      : selOf(leaf.path, off);
    h.setCur({ d: doc, s: sel, seed: cSeed });
    const pre = h.can(ed);
    if (!h.execOp(ed, act, sel, `swarm:${cs}:${s}:${act}`)) break;
    if (h.can(ed) !== pre) muts += 1;
  }
  if (muts > 0 && h.rt.hasHistory(ed)) {
    h.setCur({ d: doc, s: null, seed: cSeed });
    h.undoRedo(ed, startCan, muts * 3 + 4, cs);
  }
}
