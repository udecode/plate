import {
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type TextNode,
} from '../../../core';
import {
  docxLossyContent,
  docxPropertyDropped,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type * as M from '../../internal/docxMappingTypes.internal';
import * as A from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic } from '../../internal/types';
import {
  attachReviewRunToInlines,
  type CollectedDocxFormats,
  type CompiledParagraph,
  createFragment,
  type ElementEncoderEntry,
  extractMainStoryFootnotes,
  type MainBlockRenderRecord,
  type PendingBlock,
  type PendingFootnote,
  type PendingInline,
  type StoryCompileResult,
  type TextProvenance,
  type TextSpanRecord,
} from './compileAst';
import {
  applyBlockProps,
  copyDef,
  createStoryRuntime,
  type DecSlice,
  indexTree,
  listItemOf,
  lowerEncodedBlocks,
  lowerEncodedInlines,
  PROP_KEYS,
  resolveSyntax,
  visitLeaves,
} from './compileLower.internal';
import {
  type DocxRevision,
  type ReviewProjection,
  type ReviewRun,
  reviewTargetKey,
} from './reviewProjection';
import type { DocxExportStyles, DocxRunStyle } from './wordStyles';

type DropMap = Map<string, { count: number; dropped: string; plugin: string }>;

export const compileStorySync = (
  editor: Editor,
  storyDocument: A.EditorDocumentValue,
  storyName: string,
  formats: CollectedDocxFormats,
  styles: DocxExportStyles | undefined,
  review: ReviewProjection | undefined,
  diagnostics: DocxDiagnostic[],
  detachedSchema?: A.CompiledEditorSchema,
  storyRootKey: string = A.MAIN_ROOT_KEY,
  sharedOrder: { value: number } = { value: 0 }
): StoryCompileResult => {
  const sr = createStoryRuntime(
    editor,
    storyDocument,
    storyName,
    storyRootKey,
    styles,
    detachedSchema
  );
  const occMap = new Map<string, number>();
  const textSpans: TextSpanRecord[] = [];
  const renderedRoots = new Set<string>();
  const missingMarks = new Set<string>();
  const drops: [DropMap, DropMap, DropMap] = [new Map(), new Map(), new Map()];
  const mainBlockRecords = new Map<number, MainBlockRenderRecord>();
  const voidCovered = new Set<ReviewRun>();
  let hasAsyncAssets = false;

  const bump = (map: DropMap, k: string, plugin: string, dropped: string) => {
    const cur = map.get(k);
    if (cur) cur.count += 1;
    else map.set(k, { count: 1, dropped, plugin });
  };
  const nextOcc = (root: string) => {
    const n = (occMap.get(root) ?? 0) + 1;
    occMap.set(root, n);
    return n;
  };
  const reportDiag = (
    i: M.DocxFormatDiagnosticInput,
    root: string,
    path: Path
  ) => {
    if (i.code === 'lossy-content') {
      diagnostics.push(
        docxLossyContent({ feature: i.feature, message: i.message, path, root })
      );
    } else if (i.code === 'property-dropped') {
      bump(
        drops[0],
        `${i.feature ?? 'property'}\0${i.message}`,
        i.feature ?? 'property',
        i.message
      );
    } else if (i.code === 'resource-omitted') {
      diagnostics.push(
        docxResourceOmitted({
          feature: i.feature,
          impact: i.impact ?? 'lossy',
          message: i.message,
          path,
          root,
        })
      );
    } else {
      diagnostics.push(
        docxUnsupportedContent({
          action: i.action ?? 'dropped',
          feature: i.feature,
          impact: i.impact ?? 'lossy',
          message: i.message,
          path,
          root,
        })
      );
    }
  };

  const coverVoid = (el: ElementNode, root: string, path: Path) => {
    if (review) {
      visitLeaves(el.children, path, (_n, p) => {
        const r = review.runsByTarget.get(reviewTargetKey(root, 'text', p));
        if (r) voidCovered.add(r);
      });
    }
  };
  const voidAnchorsOf = (
    el: ElementNode,
    root: string,
    path: Path,
    occ: number,
    ru: Set<string>
  ): PendingInline[] => {
    const out: PendingInline[] = [];
    visitLeaves(el.children, path, (c, p) => {
      ru.add(root);
      sharedOrder.value += 1;
      out.push({
        kind: 'voidAnchor',
        provenance: {
          length: c.text.length,
          occurrence: occ,
          order: sharedOrder.value,
          path: p,
          pathKey: p.join(','),
          root,
        },
      });
    });
    return out;
  };

  const resolveMarks = (
    node: TextNode,
    root: string,
    path: Path,
    silent = false
  ): M.DocxRunMarks | undefined => {
    const marks: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === 'text' || k === 'authored' || v === undefined || v === false) {
        continue;
      }
      const enc = formats.markEncoders.get(k);
      if (enc) {
        const res = enc.encode({
          ...sr.readCtx(root, enc.owner),
          node,
          report: silent ? () => {} : (i) => reportDiag(i, root, path),
          value: v,
        });
        if (res) Object.assign(marks, res);
        continue;
      }
      if (silent) continue;
      const drop = formats.markDropped.get(k);
      if (drop) {
        bump(drops[1], k, drop.plugin, drop.dropped);
        continue;
      }
      const owner = formats.schemaMarks.get(k);
      if (owner && !missingMarks.has(`${storyName}:${owner}`)) {
        missingMarks.add(`${storyName}:${owner}`);
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: owner,
            impact: 'lossy',
            message: `Plugin "${owner}" has no DOCX mark mapping, so its formatting was dropped.`,
            path,
            root,
          })
        );
      }
    }
    return Object.keys(marks).length ? marks : undefined;
  };

  const compileText = (
    node: TextNode,
    root: string,
    path: Path,
    occ: number,
    decs: readonly DecSlice[],
    ru: Set<string>
  ): PendingInline[] => {
    ru.add(root);
    const pk = path.join(',');
    sharedOrder.value += 1;
    const prov: TextProvenance = {
      length: node.text.length,
      occurrence: occ,
      order: sharedOrder.value,
      path,
      pathKey: pk,
      root,
    };
    const marks = resolveMarks(node, root, path);
    const run = review?.runsByTarget.get(reviewTargetKey(root, 'text', path));
    const prev = run?.format
      ? resolveMarks({ ...node, ...run.format.previous }, root, path, true)
      : undefined;
    const base = {
      ...(marks ? { marks } : {}),
      ...(prev ? { previousMarks: prev } : {}),
      provenance: prov,
      ...(run ? { reviewRun: run } : {}),
    };
    const leafDecs = decs.filter((d) => d.pathKey === pk);
    if (!leafDecs.length || !node.text.length) {
      return [
        {
          ...base,
          kind: 'text',
          sliceEnd: node.text.length,
          sliceStart: 0,
          text: node.text,
        },
      ];
    }

    const bounds = new Set<number>([0, node.text.length]);
    for (const d of leafDecs) {
      bounds.add(Math.max(0, Math.min(node.text.length, d.start)));
      bounds.add(Math.max(0, Math.min(node.text.length, d.end)));
    }
    const sorted = [...bounds].sort((a, b) => a - b);
    const runs: PendingInline[] = [];
    for (let i = 0; i < sorted.length - 1; i += 1) {
      const [s, e] = [sorted[i], sorted[i + 1]];
      if (s === e) continue;
      let look: DocxRunStyle | undefined;
      for (const d of leafDecs) {
        if (d.start < e && d.end > s) {
          const m = resolveSyntax(d.className, styles?.codeBlock?.syntax);
          if (m) look = look ? { ...look, ...m } : m;
        }
      }
      runs.push({
        ...base,
        kind: 'text',
        ...(look ? { lookMarks: look } : {}),
        sliceEnd: e,
        sliceStart: s,
        text: node.text.slice(s, e),
      });
    }
    return runs;
  };

  const markAsync = () => {
    hasAsyncAssets = true;
  };
  const lowerInl = (
    items: readonly M.DocxInline[],
    ru: Set<string>,
    inh?: M.DocxRunMarks
  ): PendingInline[] =>
    lowerEncodedInlines(items, ru, diagnostics, markAsync, inh);

  const lowerBlk = (
    items: readonly M.DocxBlock[],
    ru: Set<string>,
    defRoot: string
  ): PendingBlock[] =>
    lowerEncodedBlocks(items, ru, defRoot, diagnostics, markAsync);

  const makeCtx = (
    el: ElementNode,
    root: string,
    path: Path,
    occ: number,
    stack: readonly string[],
    enc: ElementEncoderEntry,
    decs: readonly DecSlice[]
  ): M.DocxEncodeContext => {
    const resCh = (children?: readonly Descendant[]) => {
      const nodes = children ?? el.children;
      const direct = sr.cLocs.get(nodes);
      const first =
        !direct && nodes.length ? sr.nLocs.get(nodes[0]) : undefined;
      const loc =
        direct ??
        (first
          ? { parentPath: first.path.slice(0, -1), root: first.root }
          : { parentPath: path, root });
      const sw = loc.root !== root;
      return {
        nodes,
        occ: sw ? nextOcc(loc.root) : occ,
        pp: loc.parentPath,
        root: loc.root,
        stack: sw ? [...stack, loc.root] : stack,
      };
    };
    return {
      ...sr.readCtx(root, enc.owner),
      ...A.createPluginFormatModelView(storyDocument, el, path, root),
      contentRoot: (slot: string) => {
        const target = sr.schema.getElementContentRoots(el)[slot];
        if (!target) {
          throw new Error(
            `Element "${el.type}" does not own content root slot "${slot}".`
          );
        }
        if (stack.includes(target)) {
          throw new Error(
            `Content root "${target}" cannot recursively render itself.`
          );
        }
        const nodes = A.readNamedRootChildren(storyDocument.roots, target);
        if (!nodes) return [];
        if (!sr.cLocs.has(nodes)) {
          indexTree(nodes, target, [], sr.nLocs, sr.cLocs);
        }
        return nodes;
      },
      encodeBlocks: (ch) => {
        const r = resCh(ch);
        const ru = new Set<string>();
        const blocks = compileBlkList(
          r.nodes,
          r.root,
          r.pp,
          r.occ,
          r.stack,
          ru
        );
        return blocks.length
          ? [createFragment({ blocks, kind: 'blocks', rootsUsed: ru })]
          : [];
      },
      encodeInlines: (ch) => {
        const r = resCh(ch);
        const ru = new Set<string>();
        const inlines = compileInlList(
          r.nodes,
          r.root,
          r.pp,
          r.occ,
          r.stack,
          decs,
          ru
        );
        return inlines.length
          ? [createFragment({ inlines, kind: 'inlines', rootsUsed: ru })]
          : [];
      },
      key: (t) => sr.key(root, t ?? el),
      node: el,
      readPlugin: () => undefined,
      report: (i) => reportDiag(i, root, path),
    };
  };

  const voidMarks = (el: ElementNode, root: string, path: Path) =>
    sr.schema.isMarkableVoid(el) &&
    el.children.length === 1 &&
    isTextNode(el.children[0])
      ? resolveMarks(el.children[0], root, [...path, 0])
      : undefined;

  const compileInlEl = (
    el: ElementNode,
    root: string,
    path: Path,
    occ: number,
    stack: readonly string[],
    decs: readonly DecSlice[],
    ru: Set<string>
  ): PendingInline[] => {
    ru.add(root);
    const isVoid = sr.schema.isVoid(el);
    const revRun = isVoid
      ? review?.runsByTarget.get(reviewTargetKey(root, 'element', path))
      : undefined;
    const anchors = isVoid ? voidAnchorsOf(el, root, path, occ, ru) : [];
    const fin = (items: PendingInline[]) =>
      attachReviewRunToInlines([...anchors, ...items], revRun);

    const tf = formats.elementTextFormats.get(el.type);
    if (tf) {
      bump(drops[0], el.type, tf.plugin, tf.dropped);
      const txt = tf.text({ node: el });
      const vm = voidMarks(el, root, path);
      return fin(
        txt ? [{ kind: 'text', ...(vm ? { marks: vm } : {}), text: txt }] : []
      );
    }
    const enc = formats.elementEncoders.get(el.type);
    if (enc) {
      if (isVoid) coverVoid(el, root, path);
      const raw = enc.encode(makeCtx(el, root, path, occ, stack, enc, decs));
      if (raw == null) return anchors;
      const lowered = lowerInl(
        (Array.isArray(raw) ? raw : [raw]) as M.DocxInline[],
        ru,
        voidMarks(el, root, path)
      );
      const tk = reviewTargetKey(root, 'element', path);
      const sRev = !isVoid ? review?.structuresByTarget.get(tk) : undefined;
      if (sRev && review) {
        const sk = review.structureKindByTarget.get(tk);
        const sp = review.structurePreviousByTarget.get(tk);
        for (const item of lowered) {
          if (item.kind !== 'link') continue;
          if (sk === 'wrap' || sk === 'unwrap') {
            item.linkRevision = { kind: sk, revision: sRev };
          } else if (typeof sp?.url === 'string' && sp.url !== item.url) {
            item.linkRevision = {
              kind: 'urlChange',
              previousUrl: sp.url,
              revision: sRev,
            };
          }
        }
      }
      const prevLatex = revRun?.format?.previous?.latex;
      if (typeof prevLatex === 'string') {
        for (const i of lowered) {
          if (i.kind === 'inlineEquation' && prevLatex !== i.latex) {
            i.previousLatex = prevLatex;
          }
        }
      }
      return fin(lowered);
    }
    diagnostics.push(
      docxUnsupportedContent({
        action: isVoid ? 'dropped' : 'unwrapped',
        feature: el.type,
        impact: 'lossy',
        message: `Element "${el.type}" has no DOCX mapping, so it was ${isVoid ? 'dropped' : 'unwrapped'}.`,
        path,
        root,
      })
    );
    return isVoid
      ? anchors
      : compileInlList(el.children, root, path, occ, stack, decs, ru);
  };

  const compileInlList = (
    nodes: readonly Descendant[],
    root: string,
    pp: Path,
    occ: number,
    stack: readonly string[],
    decs: readonly DecSlice[],
    ru: Set<string>
  ): PendingInline[] =>
    nodes.flatMap((c, i) => {
      const loc = sr.nLocs.get(c);
      const cp = loc && loc.root === root ? loc.path : [...pp, i];
      return isElementNode(c)
        ? compileInlEl(c, root, cp, occ, stack, decs, ru)
        : compileText(c, root, cp, occ, decs, ru);
    });

  const collectProps = (
    el: ElementNode,
    root: string,
    path: Path
  ): M.DocxBlockProps => {
    const merged: {
      -readonly [K in keyof M.DocxBlockProps]: M.DocxBlockProps[K];
    } = {};
    for (const [prop, encoders] of formats.propertyEncoders) {
      if (el[prop] === undefined) continue;
      for (const e of encoders) {
        const res = e.encode({
          ...sr.readCtx(root, e.owner),
          key: prop,
          node: el,
          report: (i) => reportDiag(i, root, path),
          value: el[prop],
        });
        if (res) copyDef(merged, res, PROP_KEYS);
      }
    }
    for (const d of formats.propertyDropped) {
      if (el[d.property] !== undefined && el[d.property] !== false) {
        bump(drops[2], `${d.plugin}:${d.property}`, d.plugin, d.dropped);
      }
    }
    return merged;
  };

  const prevBlock = (
    el: ElementNode,
    root: string,
    path: Path,
    sk?: A.AuthoredDocumentReviewMark['kind'],
    sp?: A.AuthoredDocumentReview['accepted']
  ) => {
    if (!sp) return undefined;
    const rec: Record<string, unknown> = { ...el };
    for (const [k, v] of Object.entries(sp)) {
      if (v === undefined) delete rec[k];
      else rec[k] = v;
    }
    const p = rec as ElementNode;
    const style: CompiledParagraph['previousStyle'] =
      sk === 'wrap' && el.type === 'blockquote'
        ? 'Normal'
        : p.type === 'heading' &&
            typeof p.level === 'number' &&
            p.level >= 1 &&
            p.level <= 6
          ? (`Heading${p.level}` as CompiledParagraph['previousStyle'])
          : p.type === 'blockquote'
            ? 'Quote'
            : p.type === 'codeBlock'
              ? 'HTMLPreformatted'
              : 'Normal';
    return {
      list: listItemOf(
        sr.listInstalled,
        () => sr.listOrdinal(root, p),
        p,
        {
          id: typeof p.listId === 'string' ? p.listId : '',
          root,
          story: storyName,
        },
        sr.defStyles
      ),
      props: collectProps(p, root, path),
      style,
    };
  };

  const attachRevs = (
    blocks: PendingBlock[],
    el: ElementNode,
    tk: string,
    capless: boolean,
    isVoid: boolean,
    path: Path,
    root: string,
    prev?: A.AuthoredDocumentReview['accepted'],
    sRev?: DocxRevision
  ) => {
    if (blocks.length !== 1 || !review) return;
    const f = blocks[0];
    if (f.kind === 'paragraph') {
      const r = review.runsByTarget.get(tk);
      if (r) f.reviewRun = r;
      return;
    }
    if (f.kind === 'table') {
      f.gridRevision = review.tableGridRevisionByTarget.get(tk);
      f.propertyRevision = review.tablePropertyRevisionByTarget.get(tk);
      f.rows.forEach((row, ri) => {
        const rk = reviewTargetKey(root, 'element', [...path, ri]);
        row.rowRevision = review.rowRevisionsByTarget.get(rk);
        row.propertyRevision = review.rowPropertyRevisionByTarget.get(rk);
        row.cells.forEach((cell, ci) => {
          const ck = reviewTargetKey(root, 'element', [...path, ri, ci]);
          cell.cellRevision = review.cellRevisionsByTarget.get(ck);
          cell.propertyRevision = review.cellPropertyRevisionByTarget.get(ck);
        });
      });
      return;
    }
    if (
      f.kind !== 'blockImage' &&
      !(
        isVoid &&
        (f.kind === 'blockEquation' ||
          f.kind === 'horizontalRule' ||
          f.kind === 'pageBreak' ||
          f.kind === 'toc')
      )
    ) {
      return;
    }
    const vr =
      review.runsByTarget.get(tk) ??
      (capless || isVoid
        ? review.runsByTarget.get(reviewTargetKey(root, 'text', [...path, 0]))
        : undefined);
    if (vr) {
      if (capless || isVoid) coverVoid(el, root, path);
      f.reviewRun = vr;
    }
    if (!sRev) return;
    if (f.kind === 'blockImage') {
      f.structureRevision = sRev;
      if (typeof prev?.url === 'string' && prev.url !== f.url) {
        f.previousUrl = prev.url;
      }
      if (typeof prev?.width === 'number' && prev.width !== f.widthPx) {
        f.previousWidthPx = prev.width;
      }
      const nw =
        typeof prev?.naturalWidth === 'number'
          ? prev.naturalWidth
          : typeof el.naturalWidth === 'number'
            ? el.naturalWidth
            : undefined;
      const nh =
        typeof prev?.naturalHeight === 'number'
          ? prev.naturalHeight
          : typeof el.naturalHeight === 'number'
            ? el.naturalHeight
            : undefined;
      if (typeof prev?.height === 'number' && prev.height !== f.heightPx) {
        f.previousHeightPx = prev.height;
      } else if (f.previousWidthPx !== undefined && nw && nh) {
        f.previousHeightPx = Math.round((f.previousWidthPx / nw) * nh);
      }
    } else if (f.kind === 'blockEquation') {
      f.structureRevision = sRev;
      if (typeof prev?.latex === 'string' && prev.latex !== f.latex) {
        f.previousLatex = prev.latex;
      }
    }
  };

  const compileBlkEl = (
    el: ElementNode,
    root: string,
    path: Path,
    occ: number,
    stack: readonly string[],
    ru: Set<string>
  ): PendingBlock[] => {
    ru.add(root);
    const isVoid = sr.schema.isVoid(el);
    const props = collectProps(el, root, path);
    const li = listItemOf(
      sr.listInstalled,
      () => sr.listOrdinal(root, el),
      el,
      {
        id: typeof el.listId === 'string' ? el.listId : '',
        root,
        story: storyName,
      },
      sr.defStyles
    );
    const tk = reviewTargetKey(root, 'element', path);
    const sRev = review?.structuresByTarget.get(tk);
    const sPrev = sRev ? review?.structurePreviousByTarget.get(tk) : undefined;
    const decs = sr.decorations(root, el, path);

    const tf = formats.elementTextFormats.get(el.type);
    if (tf) {
      bump(drops[0], el.type, tf.plugin, tf.dropped);
      const txt = tf.text({ node: el });
      const blocks: PendingBlock[] = [
        {
          children: [
            ...(isVoid ? voidAnchorsOf(el, root, path, occ, ru) : []),
            ...(txt ? [{ kind: 'text' as const, text: txt }] : []),
          ],
          kind: 'paragraph',
          roots: new Set([root]),
        },
      ];
      applyBlockProps(blocks, props, li, sRev);
      return blocks;
    }
    const enc = formats.elementEncoders.get(el.type);
    if (enc) {
      if (isVoid) coverVoid(el, root, path);
      const raw = enc.encode(makeCtx(el, root, path, occ, stack, enc, decs));
      if (raw == null) return [];
      const blocks = lowerBlk(
        (Array.isArray(raw) ? raw : [raw]) as M.DocxBlock[],
        ru,
        root
      );
      const capless =
        !isVoid &&
        blocks.length === 1 &&
        blocks[0]?.kind === 'blockImage' &&
        !blocks[0].caption;
      attachRevs(blocks, el, tk, capless, isVoid, path, root, sPrev, sRev);
      if ((isVoid || capless) && blocks.length) {
        const anchors = voidAnchorsOf(el, root, path, occ, ru);
        if (anchors.length) {
          if (blocks[0].kind === 'paragraph') {
            blocks[0].children.unshift(...anchors);
          } else {
            blocks[0].voidAnchors = [
              ...(blocks[0].voidAnchors ?? []),
              ...anchors,
            ];
          }
        }
      }
      applyBlockProps(
        blocks,
        props,
        li,
        sRev,
        prevBlock(el, root, path, review?.structureKindByTarget.get(tk), sPrev),
        review?.paragraphBreakByTarget.get(tk)
      );
      return blocks;
    }
    diagnostics.push(
      docxUnsupportedContent({
        action: isVoid ? 'dropped' : 'unwrapped',
        feature: el.type,
        impact: 'lossy',
        message: `Element "${el.type}" has no DOCX mapping, so it was ${isVoid ? 'dropped' : 'unwrapped'}.`,
        path,
        root,
      })
    );
    if (isVoid) return [];
    const hasBlk = el.children.some(
      (c) => isElementNode(c) && !sr.schema.isInline(c)
    );
    const blocks: PendingBlock[] = hasBlk
      ? compileBlkList(el.children, root, path, occ, stack, ru)
      : [
          {
            children: compileInlList(
              el.children,
              root,
              path,
              occ,
              stack,
              decs,
              ru
            ),
            kind: 'paragraph',
            roots: new Set([root]),
          },
        ];
    applyBlockProps(blocks, props, li, sRev);
    return blocks;
  };

  const compileBlkList = (
    nodes: readonly Descendant[],
    root: string,
    pp: Path,
    occ: number,
    stack: readonly string[],
    ru: Set<string>
  ): PendingBlock[] => {
    const out: PendingBlock[] = [];
    nodes.forEach((c, i) => {
      const loc = sr.nLocs.get(c);
      const cp = loc && loc.root === root ? loc.path : [...pp, i];
      if (isElementNode(c)) {
        const compiled = compileBlkEl(c, root, cp, occ, stack, ru);
        for (const b of compiled) {
          if (b.sourcePath === undefined) {
            b.sourcePath = cp;
            b.sourceRoot = root;
          }
          if (
            root === A.MAIN_ROOT_KEY &&
            !pp.length &&
            b.mainBlockIndex === undefined
          ) {
            b.mainBlockIndex = cp[0];
          }
        }
        out.push(...compiled);
      } else {
        const inl = compileText(c, root, cp, occ, [], ru);
        if (inl.length) {
          out.push({
            children: inl,
            kind: 'paragraph',
            roots: new Set([root]),
          });
        }
      }
    });
    return out;
  };

  const rawBlocks = compileBlkList(
    storyDocument.children,
    storyRootKey,
    [],
    nextOcc(storyRootKey),
    [storyRootKey],
    new Set()
  );
  const extracted =
    storyName === 'body'
      ? extractMainStoryFootnotes(rawBlocks, diagnostics)
      : { blocks: rawBlocks, footnotes: [] as PendingFootnote[] };
  const emittedRuns = new Set<ReviewRun>();

  const recInl = (
    items: readonly PendingInline[],
    recSpans: boolean,
    activeMain: number | undefined,
    roots: ReadonlySet<string>
  ) => {
    for (const i of items) {
      if ('reviewRun' in i && i.reviewRun) emittedRuns.add(i.reviewRun);
      if (i.kind === 'link') {
        recInl(i.children, recSpans, activeMain, roots);
        continue;
      }
      if (!recSpans) continue;
      if (i.kind === 'text' && i.provenance) {
        const p = i.provenance;
        if (p.root !== A.MAIN_ROOT_KEY) renderedRoots.add(p.root);
        const last = textSpans.at(-1);
        if (
          last?.root !== p.root ||
          last.pathKey !== p.pathKey ||
          last.occurrence !== p.occurrence
        ) {
          textSpans.push({ ...p, containerRoots: roots });
          const rec =
            activeMain !== undefined
              ? mainBlockRecords.get(activeMain)
              : undefined;
          if (rec) {
            if (p.root === A.MAIN_ROOT_KEY) {
              if (rec.seenTextPaths.has(p.pathKey)) {
                rec.duplicateTextPath = true;
              } else rec.seenTextPaths.add(p.pathKey);
              if (p.path[0] !== undefined && p.path[0] !== activeMain) {
                rec.hasSiblingMainBlock = true;
              }
            } else rec.hasForeignRoot = true;
          }
        }
      } else if (i.kind === 'voidAnchor') {
        if (i.provenance.root !== A.MAIN_ROOT_KEY) {
          renderedRoots.add(i.provenance.root);
        }
        textSpans.push({ ...i.provenance, containerRoots: roots });
      }
    }
  };

  const collectEmitted = (
    list: readonly PendingBlock[],
    recSpans: boolean,
    enclosing: number | undefined,
    cRoots: ReadonlySet<string>
  ) => {
    for (const b of list) {
      for (const r of b.roots) if (r !== A.MAIN_ROOT_KEY) renderedRoots.add(r);
      if (b.kind === 'footnoteDefinition') {
        collectEmitted(b.children, false, undefined, cRoots);
        continue;
      }
      const activeMain = recSpans ? (b.mainBlockIndex ?? enclosing) : undefined;
      const mergedRoots = recSpans
        ? new Set<string>([...cRoots, ...b.roots])
        : cRoots;
      if (activeMain !== undefined) {
        let rec = mainBlockRecords.get(activeMain);
        if (!rec) {
          mainBlockRecords.set(
            activeMain,
            (rec = {
              count: 0,
              duplicateTextPath: false,
              hasForeignRoot: false,
              hasSiblingMainBlock: false,
              seenTextPaths: new Set(),
            })
          );
        }
        if (enclosing === undefined) {
          rec.count += 1;
          rec.firstBlock ??= b;
          rec.lastBlock = b;
        }
        for (const r of b.roots) {
          if (r !== A.MAIN_ROOT_KEY) rec.hasForeignRoot = true;
        }
        if (
          b.mainBlockIndex !== undefined &&
          enclosing !== undefined &&
          b.mainBlockIndex !== enclosing
        ) {
          rec.hasSiblingMainBlock = true;
        }
      }
      if (recSpans && b.voidAnchors?.length) {
        recInl(b.voidAnchors, true, activeMain, mergedRoots);
      }
      if (b.kind === 'paragraph') {
        recInl(b.children, recSpans, activeMain, mergedRoots);
      } else if (b.kind === 'blockImage' && b.caption) {
        recInl(b.caption, recSpans, activeMain, mergedRoots);
      } else if (b.kind === 'blockquote' || b.kind === 'toc') {
        collectEmitted(b.children, recSpans, activeMain, mergedRoots);
      } else if (b.kind === 'table') {
        for (const r of b.rows) {
          for (const c of r.cells) {
            collectEmitted(c.children, recSpans, activeMain, mergedRoots);
          }
        }
      }
    }
  };

  for (const fn of extracted.footnotes) {
    collectEmitted(fn.blocks, false, undefined, new Set());
  }
  collectEmitted(extracted.blocks, true, undefined, new Set());

  if (review) {
    for (const e of review.runs) {
      if (
        (e.root === storyRootKey || renderedRoots.has(e.root)) &&
        !emittedRuns.has(e.run) &&
        !voidCovered.has(e.run)
      ) {
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'review-text-wrapper',
            impact: 'lossy',
            message:
              'A review run could not be attached because its custom DOCX encoder omitted text provenance.',
            path: e.path,
            root: e.root,
          })
        );
      }
    }
  }
  for (const map of drops) {
    for (const { count, dropped, plugin } of map.values()) {
      diagnostics.push(
        docxPropertyDropped({ count, feature: plugin, message: dropped })
      );
    }
  }

  return {
    blocks: extracted.blocks,
    diagnostics,
    footnotes: extracted.footnotes,
    hasAsyncAssets,
    mainBlockRecords,
    renderedRoots,
    textSpans,
  };
};
