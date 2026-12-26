import {
  blockCount,
  isTextNode,
  pathEquals,
  type Point,
  type TextSelection,
} from '../../core';
import { collectNodeText } from '../../core/node-query';
import {
  isPlainTextPaste,
  markPlainTextPaste,
} from '../../core/transfer-formats';
import { isCollapsedSelection, orderedSelectionPoints } from '../input-helpers';
import * as C from './core.internal';
import type { InputCore } from './core.internal';
import { runCommand, runEdit } from './edit-ops';
import { removeNodeSelectionInTx } from './model-edit';
import { isExcludedCopyBlock } from './points';

const extractRangeText = (c: InputCore, sel: TextSelection): string => {
  const [a, b] = orderedSelectionPoints(sel);
  let out = '';
  for (
    let cur: Point | null = a, prev = a.path[0];
    cur;
    cur = c.adj(cur, true)
  ) {
    if (cur.path[0] > prev) {
      out += '\n'.repeat(cur.path[0] - prev);
      prev = cur.path[0];
    }
    const leaf = c.at(cur.path);
    const end = pathEquals(cur.path, b.path);
    if (isTextNode(leaf)) {
      out += leaf.text.slice(
        cur === a ? a.offset : 0,
        end ? b.offset : undefined
      );
    }
    if (end) break;
  }
  return out;
};

export function handlePaste(c: InputCore, event: Event) {
  if (event.defaultPrevented || C.isForeignEv(c, event)) return;
  const data = (event as ClipboardEvent).clipboardData;
  if (!data) return;
  if (c.pPaste) {
    c.pPaste = false;
    markPlainTextPaste(data);
  }
  C.prevent(event);
  if (c.ro) return;
  const rawSel = C.activeSel(c);
  const sel = C.expandAtomicSel(c, rawSel);
  if (C.feats(c).writeClipboardSelection && sel && sel !== rawSel) {
    C.commitSel(c, sel, undefined, 'input:atomic-expand');
  }
  const upload =
    !isPlainTextPaste(data) &&
    data.files?.length &&
    C.feats(c).getUploadSubmitFn?.(c.ed);
  const pastePlain = (dt: any) => {
    const nextText = dt?.getData
      ? String(dt.getData('text/plain') ?? '')
      : typeof dt?.text === 'string'
        ? dt.text
        : '';
    if (!nextText) return false;
    if (!sel && !blockCount(c.ed, c.r)) {
      return c.ed.tx(
        (tx) => {
          tx.tags.add('paste');
          C.insertPara(c, tx, 0, nextText);
        },
        { merge: false, origin: 'clipboard:paste' }
      );
    }
    if (
      sel &&
      !isPlainTextPaste(dt) &&
      C.applyRules(c, sel.focus, 'paste', nextText)
    ) {
      return true;
    }
    return (
      sel &&
      runEdit(
        c,
        sel,
        nextText,
        'clipboard:paste',
        !isCollapsedSelection(sel) && !dt?.types && !!dt?.getData?.('text/html')
      )
    );
  };
  const inserted = !!(upload
    ? upload(data.files, { replaceEmpty: true })
    : runCommand(c, 'insertData', data, 'clipboard:paste', pastePlain));
  c.opt.onPasteResult?.({ diagnostics: [], inserted });
  c.sync();
}

export function handleCopy(c: InputCore, event: Event) {
  const data = (event as ClipboardEvent).clipboardData;
  const current = c.ed.state.selection;
  const rawSel = C.activeSel(c);
  const nodeSelection =
    current?.kind === 'node' && current.paths.length ? current : null;
  if (
    !data ||
    event.defaultPrevented ||
    C.isForeignEv(c, event) ||
    (!nodeSelection && (!rawSel || isCollapsedSelection(rawSel)))
  ) {
    return;
  }
  C.prevent(event);
  const keptNodePaths = nodeSelection
    ? nodeSelection.paths.filter(
        (p) => !(p.length === 1 && isExcludedCopyBlock(c.ed, c.r, p[0]))
      )
    : null;
  if (keptNodePaths && !keptNodePaths.length) return;
  const sel = nodeSelection ? rawSel : C.expandAtomicSel(c, rawSel);
  const writeCb = C.feats(c).writeClipboardSelection;
  if (writeCb) {
    const filteredNode =
      nodeSelection &&
      keptNodePaths &&
      keptNodePaths.length !== nodeSelection.paths.length
        ? { ...nodeSelection, paths: keptNodePaths }
        : null;
    const nextSel = filteredNode ?? (sel && sel !== rawSel ? sel : null);
    if (nextSel) C.commitSel(c, nextSel, undefined, 'input:clipboard-scope');
    writeCb(c.ed, data);
    if (filteredNode && nodeSelection && event.type !== 'cut') {
      C.commitSel(c, nodeSelection, undefined, 'input:clipboard-scope');
    }
  } else {
    data.setData(
      'text/plain',
      keptNodePaths
        ? keptNodePaths.map((p) => collectNodeText(c.at(p))).join('\n')
        : sel
          ? extractRangeText(c, sel)
          : ''
    );
  }
  if (event.type === 'cut' && !c.ro) {
    if (keptNodePaths) {
      C.txSync(
        c,
        (tx) => removeNodeSelectionInTx(c.ed, c.r, tx, keptNodePaths, c.rng),
        'clipboard:cut'
      );
    } else if (sel) runEdit(c, sel, '', 'clipboard:cut');
  }
}
