import {
  type Descendant,
  type Editor,
  type ElementNode,
  getPluginStore,
  hasPlugin,
  isElementNode,
  nodeKey,
  nodesGet,
  type Path,
  rangeEdges,
  type TextNode,
} from '../../../core';
import { docxUnsupportedContent } from '../../internal/diagnostics';
import type * as M from '../../internal/docxMappingTypes.internal';
import {
  getDocumentListOrdinal,
  type ListElement,
  type ListStyleScheme,
  resolveElementListStyle,
} from '../../internal/listAndTableHelpers.internal';
import * as A from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic } from '../../internal/types';
import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
import {
  type ChildrenLocation,
  type CompiledParagraph,
  type DocxListItem,
  type NodeLocation,
  type PendingBlock,
  type PendingInline,
  readFragment,
} from './compileAst';
import type { DocxRevision, ParagraphBreakRevision } from './reviewProjection';
import type { DocxExportStyles, DocxRunStyle } from './wordStyles';

export type DecSlice = {
  className: string;
  end: number;
  pathKey: string;
  start: number;
};

const SHARED_KEYS = [
  'align',
  'firstLineIndentPx',
  'indentEndPx',
  'indentPx',
  'keepLines',
  'keepNext',
  'lineHeight',
  'pageBreakAfter',
  'pageBreakBefore',
  'spaceAfterPx',
  'spaceBeforePx',
  'tabStops',
  'widowControl',
] as const;
export const PROP_KEYS = [...SHARED_KEYS, 'bookmark'] as const;
const PARA_KEYS = [
  ...PROP_KEYS,
  'bookmarkAliases',
  'codeLanguage',
  'namedBookmark',
  'style',
] as const;
const CELL_KEYS = [
  'backgroundColor',
  'borders',
  'colSpan',
  'rowSpan',
  'verticalAlign',
  'widthPct',
  'widthPx',
] as const;
const TABLE_KEYS = ['borders', 'columnWidthsPx', 'marginLeftPx'] as const;
const IMG_KEYS = ['alt', 'heightPx', 'widthPx'] as const;
const PREV_PAIRS = [
  ['align', 'previousAlign'],
  ['firstLineIndentPx', 'previousFirstLineIndentPx'],
  ['indentEndPx', 'previousIndentEndPx'],
  ['indentPx', 'previousIndentPx'],
  ['lineHeight', 'previousLineHeight'],
  ['spaceAfterPx', 'previousSpaceAfterPx'],
  ['spaceBeforePx', 'previousSpaceBeforePx'],
] as const;

export const copyDef = <T extends object, K extends keyof T>(
  dst: T,
  src: Readonly<Partial<Pick<T, K>>>,
  keys: readonly K[],
  overwrite = true
) => {
  for (const k of keys) {
    if (src[k] !== undefined && (overwrite || dst[k] === undefined)) {
      dst[k] = src[k];
    }
  }
};
const mergeMarks = (a?: M.DocxRunMarks, b?: M.DocxRunMarks) =>
  !a ? b : !b ? a : { ...a, ...b };
const mergeInlMarks = (
  items: PendingInline[],
  marks: M.DocxRunMarks
): PendingInline[] =>
  items.map((i) =>
    i.kind === 'text'
      ? { ...i, marks: mergeMarks(marks, i.marks) }
      : i.kind === 'link'
        ? { ...i, children: mergeInlMarks(i.children, marks) }
        : i
  );

export const resolveSyntax = (
  cls: string,
  syntax?: Readonly<Record<string, DocxRunStyle>>
) => {
  if (!syntax) return undefined;
  const raw = cls.split(/\s+/u).filter(Boolean);
  if (!raw.length) return undefined;
  const str = raw.map((t) => (t.startsWith('hljs-') ? t.slice(5) : t));
  const cands: string[] = [];
  if (str.length > 1) {
    cands.push(str.join('.'), raw.join('.'));
    for (let i = 0; i < str.length - 1; i += 1) {
      cands.push(`${str[i]}.${str[i + 1]}`);
    }
  }
  for (let i = str.length - 1; i >= 0; i -= 1) {
    cands.push(str[i]);
    if (raw[i] !== str[i]) cands.push(raw[i]);
  }
  return cands.map((k) => syntax[k]).find(Boolean);
};

export const listItemOf = (
  installed: boolean,
  ordinal: () => number,
  element: ElementNode,
  list: DocxListItem['list'],
  defStyles?: ListStyleScheme
): DocxListItem | undefined => {
  if (!installed) return undefined;
  const el = element as ListElement;
  const base = {
    level: Math.max(0, (el.indent ?? 1) - 1),
    levels: el.listLevels,
    list,
  };
  const exp =
    typeof el.listStyle === 'string' && el.listStyle ? el.listStyle : undefined;
  if (el.listType === 'bulleted') {
    return {
      ...base,
      marker: {
        ...(exp ? { explicitStyle: exp } : {}),
        kind: 'bulleted',
        style: resolveElementListStyle(el, defStyles) ?? 'disc',
      },
    };
  }
  if (el.listType === 'numbered') {
    return {
      ...base,
      marker: {
        ...(exp ? { explicitStyle: exp } : {}),
        kind: 'numbered',
        number: ordinal(),
        restart: el.listRestart !== undefined,
        style: resolveElementListStyle(el, defStyles) ?? 'decimal',
      },
    };
  }
  if (el.listType === 'task') {
    return {
      ...base,
      marker: {
        checked: el.checked === true,
        kind: 'task',
        strikethrough: el.listStyle !== 'no-strikethrough',
      },
    };
  }
  return undefined;
};

export const indexTree = (
  nodes: readonly Descendant[],
  root: string,
  pp: Path,
  nLocs: WeakMap<object, NodeLocation>,
  cLocs: WeakMap<readonly Descendant[], ChildrenLocation>
) => {
  cLocs.set(nodes, { parentPath: pp, root });
  nodes.forEach((n, i) => {
    const p = [...pp, i];
    nLocs.set(n, { path: p, root });
    if (isElementNode(n)) indexTree(n.children, root, p, nLocs, cLocs);
  });
};

export const visitLeaves = (
  nodes: readonly Descendant[],
  pp: Path,
  fn: (n: TextNode, p: Path) => void
) =>
  nodes.forEach((c, i) =>
    isElementNode(c)
      ? visitLeaves(c.children, [...pp, i], fn)
      : fn(c, [...pp, i])
  );

export const applyBlockProps = (
  blocks: PendingBlock[],
  props: M.DocxBlockProps,
  listItem: DocxListItem | undefined,
  structRev: DocxRevision | undefined,
  prev?: {
    list?: DocxListItem;
    props?: M.DocxBlockProps;
    style?: CompiledParagraph['previousStyle'];
  },
  pbRev?: ParagraphBreakRevision
) => {
  let bookmarked = false;
  for (const b of blocks) {
    if (b.kind === 'paragraph') {
      copyDef(b, props, SHARED_KEYS, false);
      if (
        !bookmarked &&
        props.bookmark !== undefined &&
        b.namedBookmark === undefined
      ) {
        b.namedBookmark = props.bookmark;
        bookmarked = true;
      }
      if (structRev && !b.structureRevision) {
        b.structureRevision = structRev;
        if (prev?.list) b.previousListItem = prev.list;
        if (prev?.style) b.previousStyle = prev.style;
        if (prev?.props) {
          for (const [s, d] of PREV_PAIRS) {
            if (prev.props[s] !== undefined) {
              (b as Record<string, unknown>)[d] = prev.props[s];
            }
          }
        }
      }
    } else if (b.kind === 'blockquote' || b.kind === 'toc') {
      applyBlockProps(
        b.children,
        b.kind === 'toc' || bookmarked
          ? { ...props, bookmark: undefined }
          : props,
        undefined,
        structRev,
        prev ? { props: prev.props, style: prev.style } : undefined
      );
      if (b.kind === 'blockquote' && props.bookmark !== undefined) {
        bookmarked = true;
      }
    }
  }
  if (pbRev && blocks.length) {
    const last = blocks.at(-1);
    const tgt = last?.kind === 'blockquote' ? last.children.at(-1) : last;
    if (tgt?.kind === 'paragraph') tgt.paragraphBreakRevision = pbRev;
  }
  if (listItem && blocks.length) {
    blocks[0].listItem = listItem;
    const chk =
      listItem.marker.kind === 'task' &&
      listItem.marker.checked &&
      listItem.marker.strikethrough;
    for (let i = 1; i < blocks.length; i += 1) {
      const blk = blocks[i];
      if (chk) blk.isCheckedTaskContinuation = true;
      if (blk.kind === 'paragraph' && blk.indentPx === undefined) {
        blk.indentPx = (listItem.level + 1) * 24;
      }
    }
  }
};

export const createStoryRuntime = (
  editor: Editor,
  doc: A.EditorDocumentValue,
  storyName: string,
  rootKey: string,
  styles: DocxExportStyles | undefined,
  detached: A.CompiledEditorSchema | undefined
) => {
  const nLocs = new WeakMap<object, NodeLocation>();
  const cLocs = new WeakMap<readonly Descendant[], ChildrenLocation>();
  indexTree(doc.children, rootKey, [], nLocs, cLocs);
  if (doc.roots) {
    for (const [k, nodes] of Object.entries(doc.roots)) {
      indexTree(nodes, k, [], nLocs, cLocs);
    }
  }

  const rt = A.getPlateRuntime(editor);
  const lp = rt.plugins.list;
  const listInstalled = lp !== undefined && lp.enabled !== false;
  const initStyles = (
    lp?.initialState as { defaultLevelStyles?: ListStyleScheme } | undefined
  )?.defaultLevelStyles;
  const defStyles = !listInstalled
    ? undefined
    : !detached && hasPlugin(editor, 'list')
      ? (getPluginStore<{ defaultLevelStyles?: ListStyleScheme }>(
          editor,
          'list'
        ).get()?.defaultLevelStyles ?? initStyles)
      : initStyles;

  const opKey = {};
  const baseView = detached
    ? undefined
    : A.projectEditorView(A.getEditorRuntimeOwner(editor), { document: doc });
  const views = baseView
    ? new Map<string, Editor>([[A.MAIN_ROOT_KEY, baseView]])
    : undefined;
  const getView = (r: string, bv: Editor, map: Map<string, Editor>) => {
    let v = map.get(r);
    if (!v) {
      v = A.projectEditorView(bv, { root: r });
      map.set(r, v);
    }
    return v;
  };
  const compiledSchema =
    detached ?? (baseView ? A.getCompiledEditorSchema(baseView) : undefined);
  if (!compiledSchema) {
    throw new Error('DOCX export requires a compiled editor schema.');
  }
  const schema = A.createDetachedEditorSchema(compiledSchema, doc);
  const detState = { schema, value: () => doc };
  const getOpCtx = A.createPluginFormatOperationContext(
    baseView ?? editor,
    A.getCompiledPlateModel(baseView ?? editor),
    rt.pluginList
  );
  const ctxCache = new Map<object, Map<string, ReturnType<typeof getOpCtx>>>();
  const decSources = baseView
    ? A.getPlateDecorationSources(baseView).filter((s) => s.static)
    : [];

  return {
    cLocs,
    decorations: (root: string, node: ElementNode, path: Path): DecSlice[] => {
      if (
        !baseView ||
        !views ||
        !decSources.length ||
        !styles?.codeBlock?.syntax
      ) {
        return [];
      }
      const view = getView(root, baseView, views);
      const out: DecSlice[] = [];
      for (const src of decSources) {
        for (const dec of src.read({ editor: view, entry: [node, path] })) {
          const cls =
            (!dec.kind || dec.kind === 'mark') &&
            typeof dec.attributes?.className === 'string'
              ? dec.attributes.className
              : undefined;
          if (!cls) continue;
          const rng = A.getReaderRange(dec.range, root);
          if (!rng) continue;
          const [s, e] = rangeEdges(rng);
          const pk = s.path.join(',');
          if (pk === e.path.join(',') && e.offset > s.offset) {
            out.push({
              className: cls,
              end: e.offset,
              pathKey: pk,
              start: s.offset,
            });
          }
        }
      }
      return out;
    },
    defStyles,
    key: (root: string, target: Descendant) => {
      const loc = nLocs.get(target);
      const fb = loc
        ? `${storyName}:${loc.root}:${loc.path.join('.')}`
        : undefined;
      if (!baseView || !views) return fb;
      const view = getView(loc?.root ?? root, baseView, views);
      try {
        try {
          const r = nodeKey(view, loc?.path ?? target);
          if (r != null) return String(r);
        } catch {
          /* fall back to element lookup */
        }
        const vn = loc ? nodesGet(view, loc.path)?.[0] : undefined;
        if (isElementNode(vn)) {
          const rp = nodeKey(view, vn);
          if (rp != null) return String(rp);
        }
        return isElementNode(target) &&
          typeof target.id === 'string' &&
          target.id
          ? target.id
          : fb;
      } catch {
        return fb;
      }
    },
    listInstalled,
    listOrdinal: (root: string, el: ElementNode) =>
      getDocumentListOrdinal(doc, root, el) ?? 1,
    nLocs,
    readCtx: (root: string, ownerName: string) => {
      const state =
        baseView && views ? getView(root, baseView, views).state : detState;
      let m = ctxCache.get(state);
      if (!m) ctxCache.set(state, (m = new Map()));
      let ctx = m.get(ownerName);
      if (!ctx) {
        const plugin = rt.plugins[ownerName];
        if (!plugin) {
          throw new Error(`DOCX format owner "${ownerName}" is not installed.`);
        }
        m.set(ownerName, (ctx = getOpCtx(plugin, state, opKey)));
      }
      return ctx;
    },
    schema,
  };
};

export const lowerEncodedInlines = (
  items: readonly M.DocxInline[],
  ru: Set<string>,
  diagnostics: DocxDiagnostic[],
  markAsync: () => void,
  inh?: M.DocxRunMarks
): PendingInline[] => {
  const out: PendingInline[] = [];
  for (const item of items) {
    const frag = readFragment(item);
    if (frag) {
      for (const r of frag.rootsUsed) ru.add(r);
      const list =
        frag.kind === 'inlines'
          ? frag.inlines
          : frag.blocks.flatMap((b) =>
              b.kind === 'paragraph' ? b.children : []
            );
      out.push(...(inh ? mergeInlMarks(list, inh) : list));
      continue;
    }
    const i = item as Exclude<M.DocxInline, M.DocxEncodedFragment>;
    if (i.kind === 'text') {
      const m = mergeMarks(inh, i.marks);
      out.push({
        kind: 'text',
        ...(m ? { marks: m } : {}),
        ...(i.placeholder !== undefined ? { placeholder: i.placeholder } : {}),
        text: i.text,
      });
    } else if (i.kind === 'link') {
      out.push({
        children: lowerEncodedInlines(
          i.children,
          ru,
          diagnostics,
          markAsync,
          inh
        ),
        kind: 'link',
        url: i.url,
      });
    } else if (i.kind === 'inlineEquation') {
      markAsync();
      out.push({ kind: 'inlineEquation', latex: i.latex });
    } else if (i.kind === 'lineBreak' || i.kind === 'footnoteReference') {
      out.push(
        i.kind === 'lineBreak'
          ? { kind: 'lineBreak' }
          : { kind: 'footnoteReference', ref: i.ref }
      );
    } else if (i.kind === 'inlineImage') {
      markAsync();
      const img: Extract<PendingInline, { kind: 'inlineImage' }> = {
        kind: 'inlineImage',
        url: i.url,
      };
      copyDef(img, i, IMG_KEYS);
      out.push(img);
    } else if (i.kind === 'inlineGroup') {
      out.push(
        ...lowerEncodedInlines(
          i.children,
          ru,
          diagnostics,
          markAsync,
          mergeMarks(inh, i.marks)
        )
      );
    } else if (i.kind === 'mention') {
      out.push({
        kind: 'mention',
        ...(i.label !== undefined ? { label: i.label } : {}),
        ref: i.ref,
      });
    } else if (i.kind === 'wordField') {
      if (!isAllowedDynamicWordFieldInstruction(i.instruction)) {
        diagnostics.push(
          docxUnsupportedContent({
            action: 'replaced',
            feature: 'field-instruction',
            impact: 'lossy',
            message: `DOCX export omitted unsupported Word field instruction "${i.instruction}" and kept its cached text.`,
          })
        );
        if (i.text) out.push({ kind: 'text', marks: inh, text: i.text });
      } else {
        out.push({
          instruction: i.instruction,
          kind: 'wordField',
          text: i.text ?? '',
        });
      }
    }
  }
  return out;
};

export const lowerEncodedBlocks = (
  items: readonly M.DocxBlock[],
  ru: Set<string>,
  defRoot: string,
  diagnostics: DocxDiagnostic[],
  markAsync: () => void
): PendingBlock[] => {
  const out: PendingBlock[] = [];
  for (const item of items) {
    const frag = readFragment(item);
    if (frag) {
      for (const r of frag.rootsUsed) ru.add(r);
      if (frag.kind === 'blocks') out.push(...frag.blocks);
      else if (frag.inlines.length) {
        out.push({
          children: frag.inlines,
          kind: 'paragraph',
          roots: new Set(frag.rootsUsed),
        });
      }
      continue;
    }
    const b = item as Exclude<M.DocxBlock, M.DocxEncodedFragment>;
    const bRoots = new Set<string>([defRoot]);
    const addRoots = () => {
      for (const r of bRoots) ru.add(r);
    };

    if (b.kind === 'paragraph') {
      const ch = lowerEncodedInlines(
        b.children,
        bRoots,
        diagnostics,
        markAsync
      );
      addRoots();
      const p: Extract<PendingBlock, { kind: 'paragraph' }> = {
        children: ch,
        ...(b.isCodeBlock ? { isCodeBlock: true } : {}),
        kind: 'paragraph',
        roots: bRoots,
      };
      copyDef(p, b, PARA_KEYS);
      out.push(p);
    } else if (b.kind === 'callout') {
      const body = lowerEncodedBlocks(
        b.children,
        bRoots,
        defRoot,
        diagnostics,
        markAsync
      );
      addRoots();
      const icon = b.icon?.trim();
      const bg = b.backgroundColor
        ? { backgroundColor: b.backgroundColor }
        : {};
      const bc = {
        ...bg,
        children: body.length
          ? body
          : [
              {
                children: [],
                kind: 'paragraph' as const,
                roots: new Set([defRoot]),
              },
            ],
      };
      out.push({
        borders: 'none',
        ...(b.variant ? { calloutVariant: b.variant } : {}),
        columnWidthsPx: icon ? [30, 594] : [624],
        isCallout: true,
        kind: 'table',
        roots: bRoots,
        rows: [
          {
            cells: icon
              ? [
                  {
                    ...bg,
                    children: [
                      {
                        children: [{ kind: 'text', text: icon }],
                        kind: 'paragraph',
                        roots: new Set([defRoot]),
                      },
                    ],
                    isCalloutIcon: true,
                    widthPx: 30,
                  },
                  bc,
                ]
              : [bc],
          },
        ],
      });
    } else if (b.kind === 'table') {
      const rows = b.rows.map((row) => ({
        cells: row.cells.map((cell) => {
          const cRoots = new Set<string>([defRoot]);
          const lc: Extract<
            PendingBlock,
            { kind: 'table' }
          >['rows'][number]['cells'][number] = {
            children: lowerEncodedBlocks(
              cell.children,
              cRoots,
              defRoot,
              diagnostics,
              markAsync
            ),
            ...(cell.header ? { header: true } : {}),
          };
          for (const r of cRoots) bRoots.add(r);
          copyDef(lc, cell, CELL_KEYS);
          return lc;
        }),
        ...(row.cantSplit ? { cantSplit: true } : {}),
        ...(row.header ? { header: true } : {}),
        ...(row.minHeightPx !== undefined
          ? { minHeightPx: row.minHeightPx }
          : {}),
      }));
      addRoots();
      const t: Extract<PendingBlock, { kind: 'table' }> = {
        kind: 'table',
        roots: bRoots,
        rows,
      };
      copyDef(t, b, TABLE_KEYS);
      out.push(t);
    } else if (b.kind === 'blockImage') {
      markAsync();
      const caption = b.caption
        ? lowerEncodedInlines(b.caption, bRoots, diagnostics, markAsync)
        : undefined;
      addRoots();
      const img: Extract<PendingBlock, { kind: 'blockImage' }> = {
        ...(caption ? { caption } : {}),
        kind: 'blockImage',
        roots: bRoots,
        url: b.url,
      };
      copyDef(img, b, IMG_KEYS);
      out.push(img);
    } else if (b.kind === 'blockEquation') {
      markAsync();
      addRoots();
      out.push({ kind: 'blockEquation', latex: b.latex, roots: bRoots });
    } else if (b.kind === 'horizontalRule' || b.kind === 'pageBreak') {
      addRoots();
      out.push({ kind: b.kind, roots: bRoots });
    } else {
      const ch = lowerEncodedBlocks(
        b.children,
        bRoots,
        defRoot,
        diagnostics,
        markAsync
      );
      addRoots();
      if (b.kind === 'group') out.push(...ch);
      else if (b.kind === 'footnoteDefinition') {
        out.push({
          children: ch,
          kind: 'footnoteDefinition',
          ref: b.ref,
          roots: bRoots,
        });
      } else if (b.kind === 'toc') {
        out.push({
          ...(b.captionCategory !== undefined
            ? { captionCategory: b.captionCategory }
            : {}),
          children: ch,
          kind: 'toc',
          roots: bRoots,
        });
      } else out.push({ children: ch, kind: 'blockquote', roots: bRoots });
    }
  }
  return out;
};
