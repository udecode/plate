import type { ElementNode, TextNode } from '../core';
import {
  isForbiddenCssProperty,
  isSafeInterchangeCssValue,
  sanitizeInterchangeStyleString,
  sanitizeInterchangeUrl,
} from '../interchange';
import type { AuthoredMark } from './authored.internal';
import {
  type Descendant,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  MAIN_ROOT_KEY,
  nodeText,
  type Path,
  pathIsAncestor,
  type Point,
} from './detached.internal';
import { rootChildrenOf as readRoot } from './envelope.internal';
import {
  adjacentTextPoint,
  builtinsFor,
  isDeclaredMigrationTextProperty,
  isRecord,
  mapDocumentRoots,
  mapElements,
  mapStage,
  mappedPath,
  pathKey,
  withoutKeys,
  type PointEdge,
  type ReplacementPoint,
  type StageInput,
  type StageResult,
} from './v54-context.internal';
import { drawingText, replacementText } from './v54-review.internal';

const INPUT_TRIGGERS: Readonly<Record<string, string>> = {
  emoji_input: ':',
  footnoteInput: '[^',
  mention_input: '@',
  slash_input: '/',
};
type Replacement = Readonly<{
  caret: ReplacementPoint;
  elementIndex?: number;
}> &
  (
    | Readonly<{ endEdge: ReplacementPoint; startEdge: ReplacementPoint }>
    | Readonly<{
        text: (inner: readonly number[], offset: number) => ReplacementPoint;
      }>
  );
type ChildMapping = number | Replacement;

const shown = (v: unknown, fb: string): string =>
  v == null
    ? fb
    : Array.isArray(v)
      ? v.join(',')
      : typeof v === 'object'
        ? '[object Object]'
        : typeof v === 'string'
          ? v
          : JSON.stringify(v);

const drawingData = (d: ElementNode): Record<string, unknown> =>
  isRecord(d.data) ? d.data : {};
const hasContent = (el: ElementNode) =>
  el.children.some((c) => !isTextNode(c) || c.text !== '');

const lettersBefore = (
  kids: readonly Descendant[],
  [idx, ...inner]: readonly number[]
): number => {
  let len = 0;
  for (let i = 0; i < idx; i++) len += nodeText(kids[i]).length;
  const child = kids[idx];
  return inner.length && isElementNode(child)
    ? len + lettersBefore(child.children, inner)
    : len;
};

export const migrateInputs = ({
  document,
  target,
}: StageInput): StageResult => {
  const childMappings = new Map<string, ChildMapping[]>();
  const drawingTarget = target.schema.element('code_drawing')
    ? undefined
    : builtinsFor(target).elementType('codeBlock');

  const visitChildren = (
    kids: readonly Descendant[],
    from: readonly number[],
    to: readonly number[],
    root: string
  ): readonly Descendant[] => {
    const next: Descendant[] = [];
    const mapping: ChildMapping[] = [];
    let changed = false;

    kids.forEach((child, idx) => {
      const at = next.length;
      if (
        drawingTarget &&
        isElementNode(child) &&
        child.type === 'code_drawing'
      ) {
        const loc = `${root === MAIN_ROOT_KEY ? 'children' : `roots.${root}`}.${[...from, idx].join('.children.')}`;
        const { data: _d, ...rest } = child;
        const rec = drawingData(child);
        const authored = Reflect.get(rest, 'authored') as
          | readonly AuthoredMark[]
          | undefined;
        if (authored?.some((m) => m.kind === 'format' && m.key === 'data')) {
          throw new Error(
            `Plate v54 migration cannot keep the suggested change to the drawing at ${loc}, because the code block it becomes has no data.`
          );
        }
        const path = [...to, at, 0];
        const start = { offset: 0, path };
        const hasCode = Object.hasOwn(rec, 'code');
        const block: ElementNode = {
          ...rest,
          children: [
            hasCode
              ? drawingText(rest, shown(rec.code, ''))
              : replacementText(rest.children, nodeText(rest), loc),
          ],
          language: shown(rec.drawingType, 'Mermaid').toLowerCase(),
          type: drawingTarget,
        };
        next.push(block);
        mapping.push(
          hasCode
            ? {
                caret: start,
                elementIndex: at,
                endEdge: start,
                startEdge: { offset: nodeText(block).length, path },
              }
            : {
                caret: start,
                elementIndex: at,
                text: (inner, off) => ({
                  offset: lettersBefore(child.children, inner) + off,
                  path,
                }),
              }
        );
        changed = true;
        return;
      }

      const trig =
        isElementNode(child) && Object.hasOwn(INPUT_TRIGGERS, child.type)
          ? INPUT_TRIGGERS[child.type]
          : undefined;
      if (trig !== undefined && isElementNode(child)) {
        const storedTrig = Reflect.get(child, 'trigger');
        const stored =
          typeof storedTrig === 'string' && storedTrig ? storedTrig : trig;
        const prev = next.at(-1);
        const prefix =
          stored === '[^' && prev && isTextNode(prev) && prev.text.endsWith('[')
            ? '^'
            : stored;
        const val = Reflect.get(child, 'value');
        const text = hasContent(child)
          ? [{ text: prefix }, ...child.children]
          : [{ text: prefix + (typeof val === 'string' ? val : '') }];
        const last = text.at(-1);
        next.push(...text);
        const end = {
          offset: last && isTextNode(last) ? last.text.length : 0,
          path: [...to, next.length - 1],
        };
        mapping.push(
          hasContent(child)
            ? {
                caret: end,
                text: ([first, ...inner], off) => ({
                  offset: off,
                  path: [...to, at + 1 + first, ...inner],
                }),
              }
            : {
                caret: end,
                endEdge: { offset: 0, path: end.path },
                startEdge: end,
              }
        );
        changed = true;
        return;
      }

      mapping.push(at);
      if (at !== idx) changed = true;
      if (isTextNode(child)) {
        next.push(child);
        return;
      }
      const mig = visitChildren(
        child.children,
        [...from, idx],
        [...to, at],
        root
      );
      next.push(
        mig === child.children ? child : { ...child, children: [...mig] }
      );
      if (mig !== child.children) changed = true;
    });

    if (!changed) return kids;
    childMappings.set(pathKey(root, from), mapping);
    return next;
  };

  const migratedDoc = mapDocumentRoots(document, (rc, r) =>
    visitChildren(rc, [], [], r)
  );
  if (migratedDoc === document) return { document };

  const mapPoint = (pt: Point, edge: PointEdge): Point => {
    const root = pt.root ?? MAIN_ROOT_KEY;
    const path: number[] = [];
    for (let d = 0; d < pt.path.length; d++) {
      const idx = pt.path[d];
      const m = childMappings.get(pathKey(root, pt.path.slice(0, d)))?.[idx];
      if (m === undefined) path.push(idx);
      else if (typeof m === 'number') path.push(m);
      else {
        const l =
          edge === 'caret'
            ? m.caret
            : 'text' in m
              ? m.text(pt.path.slice(d + 1), pt.offset)
              : edge === 'start'
                ? m.startEdge
                : m.endEdge;
        return { ...pt, offset: l.offset, path: [...l.path] };
      }
    }
    return { ...pt, path };
  };

  const mapEl = (root: string, src: Path): Path | null => {
    const path: number[] = [];
    for (let d = 0; d < src.length; d++) {
      const idx = src[d];
      const m = childMappings.get(pathKey(root, src.slice(0, d)))?.[idx];
      if (m === undefined) path.push(idx);
      else if (typeof m === 'number') path.push(m);
      else if (d === src.length - 1 && m.elementIndex !== undefined) {
        return [...path, m.elementIndex];
      } else return null;
    }
    return path;
  };
  return { document: migratedDoc, ...mapStage(mapPoint, mapEl) };
};

export const migrateCodeBlocks = ({
  document,
  target,
}: StageInput): StageResult => {
  const codeBlockType = builtinsFor(target).elementType('codeBlock');
  if (!codeBlockType) return { document };
  const pointMap = new Map<string, Readonly<{ offset: number; path: Path }>>();
  const flattened = new Map<string, Path[]>();

  const collect = (
    node: Descendant,
    path: Path,
    targetPath: Path,
    root: string,
    off: number
  ): number =>
    isTextNode(node)
      ? (pointMap.set(pathKey(root, path), { offset: off, path: targetPath }),
        off + node.text.length)
      : node.children.reduce(
          (o, c, i) => collect(c, [...path, i], targetPath, root, o),
          off
        );

  const isDisallowed = (
    k: string,
    ancestors: readonly string[],
    root: string
  ) =>
    isDeclaredMigrationTextProperty(target, k) &&
    !target.schema.property({
      ancestors,
      key: k,
      placement: 'text',
      root: root === MAIN_ROOT_KEY ? null : root,
      type: codeBlockType,
    });

  const stripText = (
    child: TextNode,
    ancestors: readonly string[],
    root: string
  ): TextNode => {
    let changed = false;
    const next: Record<string, unknown> = { text: child.text };
    for (const [k, v] of Object.entries(child)) {
      if (k === 'text') continue;
      if (isDisallowed(k, ancestors, root)) {
        changed = true;
        continue;
      }
      if (k === 'authored' && Array.isArray(v)) {
        const kept = (v as readonly AuthoredMark[]).filter(
          (m) =>
            m.kind !== 'format' ||
            (typeof m.key === 'string' && !isDisallowed(m.key, ancestors, root))
        );
        if (kept.length !== v.length) changed = true;
        if (kept.length) next[k] = kept;
        continue;
      }
      next[k] = v;
    }
    return changed ? (next as TextNode) : child;
  };

  const migrated = mapElements(document, (input, path, root, ancestors) => {
    if (input.type !== codeBlockType) return undefined;
    const loc = `${root === MAIN_ROOT_KEY ? 'children' : `roots.${root}`}.${path.join('.children.')}`;
    if (input.children.length && input.children.every(isTextNode)) {
      let changed = false;
      const kids = input.children.map((c) => {
        const nc = stripText(c, ancestors, root);
        if (nc !== c) changed = true;
        return nc;
      });
      return changed ? { ...input, children: kids } : input;
    }
    if (!input.children.every(isElementNode)) {
      throw new Error(
        `Plate v54 migration cannot flatten code block at ${loc}: expected legacy line elements.`
      );
    }
    let off = 0;
    input.children.forEach((line, i) => {
      off = collect(line, [...path, i], [...path, 0], root, off);
      if (i < input.children.length - 1) off += 1;
    });
    const list = flattened.get(root);
    if (list) list.push(path);
    else flattened.set(root, [path]);
    return {
      ...input,
      children: [
        replacementText(
          input.children,
          input.children.map(nodeText).join('\n'),
          loc
        ),
      ],
    };
  });

  if (migrated === document) return { document };
  return {
    document: migrated,
    ...mapStage(
      (pt: Point) => {
        const m = pointMap.get(pathKey(pt.root ?? MAIN_ROOT_KEY, pt.path));
        return m
          ? { ...pt, offset: m.offset + pt.offset, path: [...m.path] }
          : pt;
      },
      (root, src) =>
        flattened.get(root)?.some((bp) => pathIsAncestor(bp, src)) ? null : src
    ),
  };
};

type UrlPointMap =
  | Readonly<{ kind: 'moved'; path: Path }>
  | Readonly<{
      first: ReplacementPoint;
      kind: 'replaced';
      last: ReplacementPoint;
    }>
  | Readonly<{ index: number; kind: 'removed'; parent: Path; root: string }>;

const STYLE_MARKS = new Set([
  'backgroundColor',
  'color',
  'fontFamily',
  'fontSize',
]);

const sanitizeStyle = (el: ElementNode): ElementNode => {
  if (!Object.hasOwn(el, 'style')) return el;
  const raw = Reflect.get(el, 'style');
  if (typeof raw === 'string') {
    const clean = sanitizeInterchangeStyleString(raw);
    if (clean === raw) return el;
    const rest = withoutKeys(el, ['style']);
    return clean.length ? { ...rest, style: clean } : rest;
  }
  if (isRecord(raw)) {
    let changed = false;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (
        !isSafeObjectKey(k) ||
        isForbiddenCssProperty(k) ||
        (typeof v === 'string' && !isSafeInterchangeCssValue(v, k))
      ) {
        changed = true;
      } else clean[k] = v;
    }
    if (!changed) return el;
    const rest = withoutKeys(el, ['style']);
    return Object.keys(clean).length
      ? ({ ...rest, style: clean } as ElementNode)
      : rest;
  }
  return el;
};

export const migrateUrls = ({ document, target }: StageInput): StageResult => {
  const { elementType, mediaTypes } = builtinsFor(target);
  const fileType = elementType('file');
  const linkType = elementType('link');
  const paragraphType = elementType('paragraph') ?? 'paragraph';

  const rejects = (el: ElementNode, key: string) => {
    const v = Reflect.get(el, key);
    const val = target.schema.property({
      key,
      placement: 'element',
      type: el.type,
    })?.value.validate;
    return (
      Object.hasOwn(el, key) &&
      typeof v === 'string' &&
      val !== undefined &&
      !val(v)
    );
  };
  const rejectsHref = (el: ElementNode) => {
    if (!Object.hasOwn(el, 'href')) return false;
    const h = Reflect.get(el, 'href');
    return (
      typeof h === 'string' &&
      h !== '' &&
      sanitizeInterchangeUrl(h, 'navigation') === null
    );
  };
  const unsafeStyle = (k: string, v: unknown) => {
    if (!STYLE_MARKS.has(k) || typeof v !== 'string') return false;
    const val = target.schema.property({ key: k, placement: 'text' })?.value
      .validate;
    return val !== undefined && !val(v);
  };

  const stripUnsafe = (leaf: TextNode): TextNode => {
    let next: Record<string, unknown> | undefined;
    for (const k of STYLE_MARKS) {
      if (Object.hasOwn(leaf, k) && unsafeStyle(k, Reflect.get(leaf, k))) {
        next ??= { ...leaf };
        delete next[k];
      }
    }
    const authored = Reflect.get(leaf, 'authored');
    if (Array.isArray(authored)) {
      let ac = false;
      const out: unknown[] = [];
      for (const e of authored) {
        const key =
          e && typeof e === 'object' && Reflect.get(e, 'kind') === 'format'
            ? Reflect.get(e, 'key')
            : undefined;
        if (typeof key !== 'string' || !STYLE_MARKS.has(key)) {
          out.push(e);
          continue;
        }
        const hasB = Object.hasOwn(e, 'before');
        const bBad = hasB && unsafeStyle(key, Reflect.get(e, 'before'));
        const w = Reflect.get(e, 'write');
        const wBad =
          !!w &&
          typeof w === 'object' &&
          Reflect.get(w, 'kind') === 'set' &&
          unsafeStyle(key, Reflect.get(w, 'value'));
        if (!bBad && !wBad) {
          out.push(e);
          continue;
        }
        ac = true;
        const nw = wBad ? { kind: 'remove' } : w;
        if (
          !(hasB && !bBad) &&
          nw &&
          typeof nw === 'object' &&
          Reflect.get(nw, 'kind') === 'remove'
        ) {
          continue;
        }
        const c = { ...(e as Record<string, unknown>) };
        if (bBad) delete c.before;
        if (wBad) c.write = nw;
        out.push(c);
      }
      if (ac) {
        next ??= { ...leaf };
        if (out.length) next.authored = out;
        else delete next.authored;
      }
    }
    return (next as TextNode | undefined) ?? leaf;
  };

  const ptMap = new Map<string, UrlPointMap>();
  const elTargets = new Map<string, Path | null>();
  const recKeys: string[] = [];

  const visitChildren = (
    kids: readonly Descendant[],
    from: Path,
    to: Path,
    root: string,
    rec: boolean,
    start = 0
  ): readonly Descendant[] => {
    let changed = false;
    const next: Descendant[] = [];
    kids.forEach((c, i) => {
      const at = start + next.length;
      const m = visitNode(c, [...from, i], [...to, at], root, rec || at !== i);
      if (m.length !== 1 || m[0] !== c) changed = true;
      next.push(...m);
    });
    return changed ? next : kids;
  };

  const visitNode = (
    input: Descendant,
    from: Path,
    to: Path,
    root: string,
    rec: boolean
  ): readonly Descendant[] => {
    if (isTextNode(input)) {
      if (rec) {
        const key = pathKey(root, from);
        ptMap.set(key, { kind: 'moved', path: to });
        recKeys.push(key);
      }
      return [stripUnsafe(input)];
    }
    const isLegLink =
      input.type === linkType || (!linkType && input.type === 'a');
    const unwrap =
      (input.type === linkType &&
        (rejects(input, 'url') || rejectsHref(input))) ||
      (isLegLink && rejectsHref(input));
    const replace =
      !unwrap && mediaTypes.has(input.type) && rejects(input, 'url');
    const mark = recKeys.length;
    const kids = unwrap
      ? visitChildren(
          input.children,
          from,
          to.slice(0, -1),
          root,
          true,
          to.at(-1)
        )
      : visitChildren(input.children, from, to, root, rec || replace);
    if (unwrap) {
      elTargets.set(pathKey(root, from), null);
      return kids;
    }
    const el: ElementNode = sanitizeStyle(
      kids === input.children ? input : { ...input, children: [...kids] }
    );
    if (replace) {
      const label = Reflect.get(el, el.type === fileType ? 'name' : 'alt');
      const hasCap = kids.some((c) => !isTextNode(c) || c.text !== '');
      const lbl =
        !hasCap && typeof label === 'string' && label ? label : undefined;
      const content = hasCap
        ? [...kids]
        : lbl !== undefined
          ? [{ text: lbl }]
          : undefined;
      elTargets.set(pathKey(root, from), content ? to : null);
      if (!hasCap) {
        const parent = to.slice(0, -1);
        const index = to.at(-1) ?? 0;
        for (const k of recKeys.slice(mark)) {
          ptMap.set(
            k,
            lbl !== undefined
              ? {
                  first: { offset: 0, path: [...to, 0] },
                  kind: 'replaced',
                  last: { offset: lbl.length, path: [...to, 0] },
                }
              : { index, kind: 'removed', parent, root }
          );
        }
      }
      return content ? [{ children: content, type: paragraphType }] : [];
    }
    if (rec) elTargets.set(pathKey(root, from), to);
    if (mediaTypes.has(el.type) && rejects(el, 'sourceUrl')) {
      return [withoutKeys(el, ['sourceUrl'])];
    }
    const urlProp = target.schema.property({
      key: 'url',
      placement: 'element',
      type: el.type,
    });
    return urlProp && !urlProp.value.required && rejects(el, 'url')
      ? [withoutKeys(el, ['url'])]
      : [el];
  };

  const migratedDoc = mapDocumentRoots(document, (rc, r) =>
    visitChildren(rc, [], [], r, false)
  );
  if (migratedDoc === document) return { document };

  const mapPoint = (pt: Point, edge: PointEdge): Point | null => {
    const m = ptMap.get(pathKey(pt.root ?? MAIN_ROOT_KEY, pt.path));
    if (!m) return pt;
    if (m.kind === 'moved') return { ...pt, path: [...m.path] };
    if (m.kind === 'replaced') {
      const l = edge === 'start' ? m.last : m.first;
      return { ...pt, offset: l.offset, path: [...l.path] };
    }
    const rc = readRoot(migratedDoc, m.root) ?? [];
    const l =
      edge === 'start'
        ? adjacentTextPoint(rc, m.parent, m.index, 'forward')
        : edge === 'end'
          ? adjacentTextPoint(rc, m.parent, m.index, 'backward')
          : (adjacentTextPoint(rc, m.parent, m.index, 'backward') ??
            adjacentTextPoint(rc, m.parent, m.index, 'forward'));
    return l ? { ...pt, offset: l.offset, path: [...l.path] } : null;
  };
  return {
    document: migratedDoc,
    ...mapStage(mapPoint, (r, src) => mappedPath(elTargets, r, src)),
  };
};
