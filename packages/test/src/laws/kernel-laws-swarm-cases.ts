import {
  childrenGet,
  createEditor,
  createView,
  type Editor,
  hasHistory,
  hasPlugin,
  htmlDeserialize,
  htmlSerialize,
  InsertText,
  selectionGet,
  selectionSet,
  textInsert,
  valueRepair,
} from 'platejs';
import type { EditorSchemaContract } from 'platejs/compiler';

import { createEditorArbitrary } from '../arbitrary';
import {
  applyAction,
  canonicalDoc,
  checkReopen,
  collectLeaves,
  decideAllSuggestions,
  extractFlatText,
  invokeUndo,
  type LawRunContext,
  makePoint,
  makeRange,
  type NodeRec,
  selectionEquals,
} from './kernel-laws-helpers';
import type { KernelLawActionKind } from './types';

function createKitEditor(
  ctx: LawRunContext,
  doc: readonly NodeRec[],
  plugins = ctx.plugins
): Editor {
  return createEditor({
    initialValue: structuredClone(doc) as any,
    plugins: plugins as any,
    ...(ctx.options.schema ? { schema: ctx.options.schema } : {}),
  });
}

function checkHtmlCodecAndStaticParity(
  ctx: LawRunContext,
  ed: Editor,
  doc: readonly NodeRec[],
  caseSeed: number
): void {
  if (!hasPlugin(ed, 'html')) return;

  if (ctx.enabledLaws.has('LAW-CODEC-ROUNDTRIP')) {
    ctx.recordCheck('LAW-CODEC-ROUNDTRIP');
    try {
      const res1 = htmlSerialize(ed);
      if (res1.ok) {
        const parsed = htmlDeserialize(ed, res1.data);
        if (parsed.length > 0) {
          const ed2 = createKitEditor(ctx, parsed);
          const res2 = htmlSerialize(ed2);
          if (res2.ok && res1.data !== res2.data) {
            ctx.reportViolation({
              action: 'html-roundtrip',
              detail: `HTML codec failed idempotence (serialize->deserialize->serialize differed) on seed ${caseSeed}.`,
              initialDocument: doc,
              law: 'LAW-CODEC-ROUNDTRIP',
              seed: caseSeed,
              selection: null,
              signature: `html-idempotence:${caseSeed}`,
            });
          }
        }
      }
    } catch (error) {
      ctx.reportViolation({
        action: 'html-roundtrip',
        detail: `HTML codec threw on schema-valid document (seed ${caseSeed}): ${error instanceof Error ? error.message : String(error)}`,
        initialDocument: doc,
        law: 'LAW-CODEC-ROUNDTRIP',
        seed: caseSeed,
        selection: null,
        signature: `html-throw:${caseSeed}`,
      });
    }
  }

  if (ctx.enabledLaws.has('LAW-STATIC-PARITY')) {
    ctx.recordCheck('LAW-STATIC-PARITY');
    try {
      const res = htmlSerialize(ed);
      if (res.ok) {
        const liveText = extractFlatText(childrenGet(ed)).trim();
        const stripped = res.data
          .replace(/<[^>]+>/gu, '')
          .replace(/&amp;/gu, '&')
          .replace(/&lt;/gu, '<')
          .replace(/&gt;/gu, '>')
          .replace(/&quot;/gu, '"')
          .replace(/&#39;/gu, "'")
          .trim();
        if (liveText.length > 0 && stripped.length === 0) {
          ctx.reportViolation({
            action: 'static-html-parity',
            detail: `Static HTML output dropped all visible text (${liveText.length} chars) on seed ${caseSeed}.`,
            initialDocument: doc,
            law: 'LAW-STATIC-PARITY',
            seed: caseSeed,
            selection: null,
            signature: `static-text-dropped:${caseSeed}`,
          });
        }
      }
    } catch {
      // Codec throws are recorded under LAW-CODEC-ROUNDTRIP.
    }
  }
}

export function runArbitrarySwarmCases(
  ctx: LawRunContext,
  contract: EditorSchemaContract,
  randomCases: number,
  randomSteps: number
): void {
  const arbitrary = createEditorArbitrary(contract, {
    maxChildren: 4,
    maxDepth: 3,
  });

  const stepActions: readonly KernelLawActionKind[] = [
    'insertText',
    'insertBreak',
    'deleteBackward',
    'deleteForward',
    'toggleBold',
  ];

  for (let caseIdx = 0; caseIdx < randomCases; caseIdx += 1) {
    const caseSeed = (ctx.seed + caseIdx * 7919) >>> 0;
    let doc: NodeRec[];
    try {
      doc = arbitrary.generate(caseSeed) as unknown as NodeRec[];
    } catch {
      continue;
    }
    if (!Array.isArray(doc) || doc.length === 0) continue;

    let ed: Editor;
    try {
      ed = createKitEditor(ctx, doc);
      ed.tx((tx) => valueRepair(tx));
    } catch {
      continue;
    }

    const normalizedDoc = structuredClone(
      childrenGet(ed)
    ) as unknown as NodeRec[];
    const startCanonical = canonicalDoc(normalizedDoc);

    if (ctx.enabledLaws.has('LAW-REFUSAL-INTEGRITY')) {
      ctx.recordCheck('LAW-REFUSAL-INTEGRITY');
      const roEd = createKitEditor(ctx, normalizedDoc);
      const roView = createView(roEd, { readOnly: true });
      const beforeRo = canonicalDoc(childrenGet(roEd));
      try {
        roView.tx((tx) => tx.run(InsertText, { text: 'ILLEGAL' }));
      } catch {
        // Throwing refusal is valid.
      }
      if (canonicalDoc(childrenGet(roEd)) !== beforeRo) {
        ctx.reportViolation({
          action: 'readOnly-insertText',
          detail: `Read-only view mutated document bytes on seed ${caseSeed}.`,
          initialDocument: doc,
          law: 'LAW-REFUSAL-INTEGRITY',
          seed: caseSeed,
          selection: null,
          signature: `readonly-mutated:${caseSeed}`,
        });
      }
    }

    if (
      ctx.enabledLaws.has('LAW-VIEW-ACL-ISOLATION') &&
      ctx.options.createSuggestingPlugins
    ) {
      ctx.recordCheck('LAW-VIEW-ACL-ISOLATION');
      const sugPlugins = ctx.options.createSuggestingPlugins(
        'propose',
        'viewer-a'
      );
      const editPlugins = ctx.options.createSuggestingPlugins(
        'edit',
        'viewer-a'
      );
      const vEd = createKitEditor(ctx, normalizedDoc, sugPlugins);
      const leaves = collectLeaves(childrenGet(vEd));
      if (leaves.length > 0) {
        const sel = makeRange(makePoint(leaves[0].path, 0));
        const pre = canonicalDoc(childrenGet(vEd));
        applyAction(vEd, 'insertText', sel);
        const rej = decideAllSuggestions(
          childrenGet(vEd),
          'reject',
          editPlugins,
          ctx.options.decideSuggestions,
          ctx.options.schema
        );
        if (canonicalDoc(rej, true) !== pre) {
          ctx.reportViolation({
            action: 'proposeOnly-insertText',
            detail: `Propose-only actor edit leaked past reject boundary on seed ${caseSeed}.`,
            initialDocument: doc,
            law: 'LAW-VIEW-ACL-ISOLATION',
            seed: caseSeed,
            selection: sel,
            signature: `view-acl-leak:${caseSeed}`,
          });
        }
      }
    }

    if (ctx.enabledLaws.has('LAW-MULTI-PEER-SEC')) {
      const leaves = collectLeaves(childrenGet(ed));
      if (leaves.length >= 2) {
        const l0 = leaves[0];
        const lLast = leaves.at(-1)!;
        if (l0.path[0] !== lLast.path[0]) {
          ctx.recordCheck('LAW-MULTI-PEER-SEC');
          const edAB = createKitEditor(ctx, normalizedDoc);
          const edBA = createKitEditor(ctx, normalizedDoc);
          const selA = makeRange(makePoint(l0.path, 0));
          const selB = makeRange(makePoint(lLast.path, lLast.text.length));
          edAB.tx((tx) => {
            selectionSet(tx, selA);
            textInsert(tx, 'A');
          });
          edAB.tx((tx) => {
            selectionSet(tx, selB);
            textInsert(tx, 'B');
          });
          edBA.tx((tx) => {
            selectionSet(tx, selB);
            textInsert(tx, 'B');
          });
          edBA.tx((tx) => {
            selectionSet(tx, selA);
            textInsert(tx, 'A');
          });
          if (
            canonicalDoc(childrenGet(edAB)) !== canonicalDoc(childrenGet(edBA))
          ) {
            ctx.reportViolation({
              action: 'disjoint-peer-commute',
              detail: `Disjoint block edits did not commute on seed ${caseSeed}.`,
              initialDocument: doc,
              law: 'LAW-MULTI-PEER-SEC',
              seed: caseSeed,
              selection: selA,
              signature: `sec-non-commute:${caseSeed}`,
            });
          }
        }
      }
    }

    checkHtmlCodecAndStaticParity(ctx, ed, doc, caseSeed);

    let mutations = 0;
    for (let s = 0; s < randomSteps; s += 1) {
      const leaves = collectLeaves(childrenGet(ed));
      if (leaves.length === 0) break;
      const leaf = leaves[Math.floor(ctx.rng() * leaves.length)];
      const offset = Math.floor(ctx.rng() * (leaf.text.length + 1));
      const action = stepActions[Math.floor(ctx.rng() * stepActions.length)];
      const sel =
        action === 'toggleBold' && leaf.text.length > 0
          ? makeRange(
              makePoint(leaf.path, 0),
              makePoint(leaf.path, leaf.text.length)
            )
          : makeRange(makePoint(leaf.path, offset));

      const pre = canonicalDoc(childrenGet(ed));
      const res = applyAction(ed, action, sel);
      if (!res.ok) {
        if (ctx.enabledLaws.has('LAW-REOPEN')) {
          ctx.recordCheck('LAW-REOPEN');
          ctx.reportViolation({
            action,
            detail: `Random step ${s} (${action}) threw on seed ${caseSeed}: ${res.error}`,
            initialDocument: doc,
            law: 'LAW-REOPEN',
            seed: caseSeed,
            selection: sel,
            signature: `swarm-throw:${action}:${caseSeed}`,
          });
        }
        break;
      }
      if (canonicalDoc(childrenGet(ed)) !== pre) mutations += 1;

      if (ctx.enabledLaws.has('LAW-REOPEN')) {
        ctx.recordCheck('LAW-REOPEN');
        const reopen = checkReopen(
          childrenGet(ed),
          ctx.plugins,
          ctx.options.schema
        );
        if (!reopen.ok) {
          ctx.reportViolation({
            action,
            detail: `Swarm step ${s} (${action}) produced non-reopenable document on seed ${caseSeed}: ${reopen.error}`,
            initialDocument: doc,
            law: 'LAW-REOPEN',
            seed: caseSeed,
            selection: sel,
            signature: `swarm-reopen:${action}:${reopen.error?.slice(0, 60) ?? 'err'}`,
          });
          break;
        }
      }
    }

    if (
      ctx.enabledLaws.has('LAW-HISTORY-UNDO') &&
      mutations > 0 &&
      hasHistory(ed)
    ) {
      ctx.recordCheck('LAW-HISTORY-UNDO');
      for (let u = 0; u < mutations * 3 + 4; u += 1) {
        if (canonicalDoc(childrenGet(ed)) === startCanonical) break;
        const preUndo = canonicalDoc(childrenGet(ed));
        const preSel = selectionGet(ed);
        try {
          invokeUndo(ed);
        } catch {
          break;
        }
        if (
          canonicalDoc(childrenGet(ed)) === preUndo &&
          selectionEquals(selectionGet(ed), preSel)
        ) {
          break;
        }
      }
      if (canonicalDoc(childrenGet(ed)) !== startCanonical) {
        ctx.reportViolation({
          action: 'swarm-undo-to-start',
          detail: `Undo-to-start failed after ${mutations} Swarm mutations on seed ${caseSeed}.`,
          initialDocument: doc,
          law: 'LAW-HISTORY-UNDO',
          seed: caseSeed,
          selection: null,
          signature: `swarm-undo-to-start:${caseSeed}`,
        });
      }
    }
  }
}
