import type { ElementNode } from '../core';
import type { AuthoredMark } from './authored.internal';
import {
  type Descendant,
  isElementNode,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
} from './detached.internal';
import type { DocumentMigrationTarget } from './document-migrations';
import { deriveDocumentValue, type Value } from './envelope.internal';
import {
  BOARD_SHAPES_SLOT,
  BOARD_STROKE_REACH,
  type BoardPlace,
  type BoardStyleSize,
} from './schema-plugins.internal';
import {
  builtinsFor,
  forEachDocumentRoot,
  hasText,
  isRecord,
  mapElements,
  mapStage,
  pathKey,
  v54Fail,
  withoutKeys,
  type StageInput,
  type StageResult,
} from './v54-context.internal';
import { drawingText } from './v54-review.internal';

const DEFAULT_STROKES = new Set(['#000', '#000000', '#1e1e1e']);
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const GEO_TYPES = new Set(['diamond', 'ellipse', 'rectangle']);

type Rec = Readonly<Record<string, unknown>>;
type Draft = ElementNode & Record<string, unknown>;
type Box = Readonly<{ height: number; width: number; x: number; y: number }>;

const isFin = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);
const rawId = (el: Rec) => (typeof el.id === 'string' ? el.id : '');
const toFrac = (v: number, from: number, len: number) =>
  len > 0 ? Math.round(((v - from) / len) * 10_000) / 10_000 : 0.5;
const mapSize = (
  v: unknown,
  s: number,
  m: number,
  l: number
): BoardStyleSize | undefined =>
  !isFin(v) ? undefined : v <= s ? 's' : v <= m ? 'm' : v <= l ? 'l' : 'xl';
const readText = (el: Rec) =>
  typeof el.originalText === 'string'
    ? el.originalText
    : typeof el.text === 'string'
      ? el.text
      : '';
const textBlocks = (text: string, type: string): ElementNode[] =>
  text.split('\n').map((l) => ({ children: [{ text: l }], type }));

const genOrderKeys = (count: number): string[] => {
  const keys: string[] = [];
  let head = 97;
  let digits = [0];
  for (let i = 0; i < count; i += 1) {
    keys.push(String.fromCharCode(head) + digits.map((d) => B62[d]).join(''));
    let carry = true;
    for (let j = digits.length - 1; j >= 0 && carry; j -= 1) {
      digits[j] += 1;
      if (digits[j] < 62) carry = false;
      else digits[j] = 0;
    }
    if (carry) {
      head += 1;
      digits = new Array<number>(digits.length + 1).fill(0);
    }
  }
  return keys;
};

const allocUnique = (pref: unknown, fb: string, used: Set<string>): string => {
  const base = hasText(pref) ? pref.trim() : `${fb}-1`;
  let cand = base;
  let s = 2;
  while (used.has(cand)) {
    cand = `${base}-${s}`;
    s += 1;
  }
  used.add(cand);
  return cand;
};

// flags: 1=opacity 2=strokeColor 4=strokeWidth 8=dash 16=fill
const styleShape = (
  node: Draft,
  el: Rec,
  flags: number,
  fontSize?: unknown
) => {
  if (
    flags & 8 &&
    (el.strokeStyle === 'dashed' ||
      el.strokeStyle === 'dotted' ||
      el.strokeStyle === 'solid')
  ) {
    node.dash = el.strokeStyle;
  }
  if (flags & 16 && typeof el.backgroundColor === 'string') {
    const t = el.backgroundColor.trim();
    node.fill = t === '' || t.toLowerCase() === 'transparent' ? 'none' : t;
  }
  if (flags & 1 && isFin(el.opacity)) {
    node.opacity = Math.min(1, Math.max(0.1, Math.round(el.opacity) / 100));
  }
  if (flags & 2 && typeof el.strokeColor === 'string') {
    const t = el.strokeColor.trim();
    if (t && !DEFAULT_STROKES.has(t.toLowerCase())) node.strokeColor = t;
  }
  if (flags & 4) {
    const sw = mapSize(el.strokeWidth, 1, 2, 4);
    if (sw) node.strokeWidth = sw;
  }
  const ts = mapSize(fontSize, 14, 20, 28);
  if (ts) node.textSize = ts;
};

const normBox = (el: Rec, minW = 1, minH = 1): Box | null => {
  const { height, width, x, y } = el;
  if (!isFin(x) || !isFin(y) || !isFin(width) || !isFin(height)) return null;
  return {
    height: Math.max(minH, Math.abs(height)),
    width: Math.max(minW, Math.abs(width)),
    x: width < 0 ? x + width : x,
    y: height < 0 ? y + height : y,
  };
};

const readPts = (el: Rec): Array<readonly [number, number]> => {
  const { points, x, y } = el;
  if (!isFin(x) || !isFin(y) || !Array.isArray(points)) return [];
  const out: Array<readonly [number, number]> = [];
  for (const pt of points) {
    if (!Array.isArray(pt) || pt.length < 2 || !isFin(pt[0]) || !isFin(pt[1])) {
      return [];
    }
    out.push([x + pt[0], y + pt[1]]);
  }
  return out;
};

const labelBlockFor = (
  target: DocumentMigrationTarget,
  shapeType: string | undefined,
  para: string | undefined
): string | null => {
  const c = shapeType ? target.schema.element(shapeType)?.content : undefined;
  if (!c) return null;
  if (
    para &&
    (c.allowsUnknownElements || c.allowedElementTypes.includes(para))
  ) {
    return para;
  }
  return typeof c.default === 'object' && c.default !== null
    ? c.default.type
    : (c.allowedElementTypes[0] ?? null);
};

type Item =
  | Readonly<{ box: Box; el: Rec; kind: 'frame'; shapeId: string; src: number }>
  | Readonly<{
      box: Box;
      el: Rec;
      kind: 'geo' | 'text';
      shapeId: string;
      src: number;
    }>
  | Readonly<{
      box: Box;
      dataURL: string;
      el: Rec;
      kind: 'image';
      shapeId: string;
      src: number;
    }>
  | Readonly<{
      el: Rec;
      kind: 'arrow' | 'stroke';
      pts: ReadonlyArray<readonly [number, number]>;
      shapeId: string;
      src: number;
    }>;

const convertScene = (
  allowed: ReadonlySet<string> | null,
  bt: ReturnType<typeof builtinsFor>['board'],
  data: unknown,
  imgType: string | undefined,
  paraType: string | undefined,
  target: DocumentMigrationTarget,
  usedIds: Set<string>
): Readonly<{ height: number; shapes: ElementNode[] }> => {
  if (!isRecord(data) || !Array.isArray(data.elements)) {
    return { height: 480, shapes: [] };
  }
  const files = isRecord(data.files) ? data.files : {};
  const rawEls = data.elements.filter(
    (e): e is Rec => isRecord(e) && e.isDeleted !== true
  );
  const can = (t: string | undefined): t is string =>
    t !== undefined && (allowed === null || allowed.has(t));
  const fT = can(bt.frame) ? bt.frame : undefined;
  const gT = can(bt.geo) ? bt.geo : undefined;
  const tT = can(bt.text) ? bt.text : undefined;
  const aT = can(bt.arrow) ? bt.arrow : undefined;
  const sT = can(bt.stroke) ? bt.stroke : undefined;
  const iT = can(bt.image) ? bt.image : undefined;
  const ic = iT ? target.schema.element(iT)?.content : undefined;
  const imgOk = Boolean(
    ic &&
    imgType &&
    (ic.allowsUnknownElements || ic.allowedElementTypes.includes(imgType))
  );
  const imgVal = imgOk
    ? target.schema.property({
        key: 'url',
        placement: 'element',
        type: imgType,
      })?.value.validate
    : undefined;
  const gLbl = labelBlockFor(target, gT, paraType);
  const aLbl = labelBlockFor(target, aT, paraType);
  const tLbl = labelBlockFor(target, tT, paraType);

  const containers = new Set<string>();
  for (const el of rawEls) {
    const id = rawId(el);
    if (
      id &&
      ((gT &&
        gLbl &&
        typeof el.type === 'string' &&
        GEO_TYPES.has(el.type) &&
        normBox(el)) ||
        (aT && aLbl && el.type === 'arrow' && readPts(el).length >= 2))
    ) {
      containers.add(id);
    }
  }
  const bound = new Map<
    string,
    Readonly<{ fontSize: unknown; text: string }>
  >();
  const consumed = new Set<Rec>();
  for (const el of rawEls) {
    const cid =
      el.type === 'text' && typeof el.containerId === 'string'
        ? el.containerId
        : '';
    if (cid && containers.has(cid) && !bound.has(cid)) {
      bound.set(cid, { fontSize: el.fontSize, text: readText(el) });
      consumed.add(el);
    }
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const inc = (x0: number, y0: number, y1: number) => {
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (y1 > maxY) maxY = y1;
  };
  const items: Item[] = [];

  rawEls.forEach((el, src) => {
    if (consumed.has(el)) return;
    const shapeId = allocUnique(el.id, `excal-${src + 1}`, usedIds);
    const k = el.type;
    if ((k === 'frame' || k === 'magicframe') && fT) {
      const box = normBox(el);
      if (box) {
        inc(box.x, box.y, box.y + box.height);
        items.push({ box, el, kind: 'frame', shapeId, src });
      }
    } else if (typeof k === 'string' && GEO_TYPES.has(k) && gT && gLbl) {
      const box = normBox(el);
      if (box) {
        inc(box.x, box.y, box.y + box.height);
        items.push({ box, el, kind: 'geo', shapeId, src });
      }
    } else if (k === 'text' && tT && tLbl) {
      const box = normBox(el, 24, 32);
      if (box) {
        inc(box.x, box.y, box.y + box.height);
        items.push({ box, el, kind: 'text', shapeId, src });
      }
    } else if ((k === 'freedraw' || k === 'line') && sT) {
      const pts = readPts(el);
      if (pts.length) {
        for (const [px, py] of pts) {
          inc(
            px - BOARD_STROKE_REACH,
            py - BOARD_STROKE_REACH,
            py + BOARD_STROKE_REACH
          );
        }
        items.push({ el, kind: 'stroke', pts, shapeId, src });
      }
    } else if (k === 'image' && iT && imgOk && imgType) {
      const box = normBox(el);
      const f =
        typeof el.fileId === 'string' && el.fileId
          ? files[el.fileId]
          : undefined;
      const dataURL = isRecord(f) ? f.dataURL : undefined;
      if (box && hasText(dataURL) && (!imgVal || imgVal(dataURL))) {
        inc(box.x, box.y, box.y + box.height);
        items.push({ box, dataURL, el, kind: 'image', shapeId, src });
      }
    } else if (k === 'arrow' && aT && aLbl) {
      const pts = readPts(el);
      if (pts.length >= 2) {
        for (const [px, py] of pts) inc(px, py, py);
        items.push({ el, kind: 'arrow', pts, shapeId, src });
      }
    }
  });

  const dx = Number.isFinite(minX) ? 40 - minX : 0;
  const dy = Number.isFinite(minY) ? 40 - minY : 0;
  const height =
    Number.isFinite(minY) && Number.isFinite(maxY)
      ? Math.min(640, Math.max(320, Math.round(maxY - minY + 80)))
      : 480;
  const framesById = new Map<
    string,
    Readonly<{ origin: BoardPlace; shapeId: string }>
  >();
  const targets = new Map<string, string>();
  const regT = (el: Rec, sid: string) => {
    const id = rawId(el);
    if (id && !targets.has(id)) targets.set(id, sid);
  };
  const placeFor = (el: Rec, ax: number, ay: number) => {
    const fr =
      typeof el.frameId === 'string' && el.frameId
        ? framesById.get(el.frameId)
        : undefined;
    return fr
      ? {
          frame: fr.shapeId,
          frameOrigin: fr.origin,
          x: ax - fr.origin.x,
          y: ay - fr.origin.y,
        }
      : { x: ax, y: ay };
  };
  const endOf = (binding: unknown, pt: readonly [number, number]) => {
    const tid =
      isRecord(binding) && typeof binding.elementId === 'string'
        ? binding.elementId
        : '';
    const shape = tid ? targets.get(tid) : undefined;
    return shape
      ? { anchor: [0.5, 0.5], shape, x: pt[0] + dx, y: pt[1] + dy }
      : { x: pt[0] + dx, y: pt[1] + dy };
  };

  // Pre-register frame origins and non-arrow targets so shapes can bind in one pass.
  for (const it of items) {
    if (it.kind === 'frame') {
      const origin: BoardPlace = { x: it.box.x + dx, y: it.box.y + dy };
      const id = rawId(it.el);
      if (id && !framesById.has(id)) {
        framesById.set(id, { origin, shapeId: it.shapeId });
      }
    }
    if (it.kind !== 'stroke' && it.kind !== 'arrow') regT(it.el, it.shapeId);
  }

  const ordered = items
    .map((it): Readonly<{ el: Draft; layer: number; src: number }> | null => {
      const { el, shapeId, src } = it;
      if (it.kind === 'frame' && fT) {
        const origin: BoardPlace = { x: it.box.x + dx, y: it.box.y + dy };
        return {
          el: {
            children: [{ text: '' }],
            place: { origin, x: origin.x, y: origin.y },
            shapeId,
            size: { height: it.box.height, width: it.box.width },
            type: fT,
            ...(typeof el.name === 'string' && el.name.length
              ? { name: el.name }
              : {}),
          },
          layer: 0,
          src,
        };
      }
      if (it.kind === 'geo' && gT && gLbl) {
        const b = bound.get(rawId(el));
        const node: Draft = {
          children: textBlocks(b?.text ?? '', gLbl),
          geo: String(el.type),
          place: placeFor(el, it.box.x + dx, it.box.y + dy),
          shapeId,
          size: { height: it.box.height, width: it.box.width },
          type: gT,
        };
        styleShape(node, el, 31, b?.fontSize);
        return { el: node, layer: 1, src };
      }
      if (it.kind === 'text' && tT && tLbl) {
        const node: Draft = {
          autoSize: false,
          children: textBlocks(readText(el), tLbl),
          place: placeFor(el, it.box.x + dx, it.box.y + dy),
          shapeId,
          size: { height: it.box.height, width: it.box.width },
          type: tT,
        };
        styleShape(node, el, 1, el.fontSize);
        return { el: node, layer: 1, src };
      }
      if (it.kind === 'stroke' && sT) {
        const tr = it.pts.map(([px, py]) => [px + dx, py + dy] as const);
        const fx = Math.min(...tr.map(([px]) => px));
        const fy = Math.min(...tr.map(([, py]) => py));
        const ew = Math.max(...tr.map(([px]) => px)) - fx;
        const eh = Math.max(...tr.map(([, py]) => py)) - fy;
        const pres = Array.isArray(el.pressures) ? el.pressures : [];
        const flat: number[] = [];
        tr.forEach(([px, py], i) =>
          flat.push(
            toFrac(px, fx, ew),
            toFrac(py, fy, eh),
            isFin(pres[i]) ? Math.min(1, Math.max(0, pres[i])) : 0.5
          )
        );
        const node: Draft = {
          children: [{ text: '' }],
          place: placeFor(el, fx - BOARD_STROKE_REACH, fy - BOARD_STROKE_REACH),
          points: flat,
          shapeId,
          size: {
            height: eh + 2 * BOARD_STROKE_REACH,
            width: ew + 2 * BOARD_STROKE_REACH,
          },
          type: sT,
        };
        styleShape(node, el, 3);
        return { el: node, layer: 1, src };
      }
      if (it.kind === 'image' && iT && imgType) {
        return {
          el: {
            children: [
              { children: [{ text: '' }], type: imgType, url: it.dataURL },
            ],
            place: placeFor(el, it.box.x + dx, it.box.y + dy),
            shapeId,
            size: { height: it.box.height, width: it.box.width },
            type: iT,
          },
          layer: 1,
          src,
        };
      }
      if (it.kind === 'arrow' && aT && aLbl) {
        const sPt = it.pts[0];
        const ePt = it.pts.at(-1);
        if (!sPt || !ePt) return null;
        const b = bound.get(rawId(el));
        const node: Draft = {
          children: textBlocks(b?.text ?? '', aLbl),
          end: endOf(el.endBinding, ePt),
          shapeId,
          start: endOf(el.startBinding, sPt),
          type: aT,
        };
        styleShape(node, el, 15, b?.fontSize);
        return { el: node, layer: 1, src };
      }
      return null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.layer - b.layer || a.src - b.src);

  const keys = genOrderKeys(ordered.length);
  return {
    height,
    shapes: ordered.map((x, i) => ({ ...x.el, zIndex: keys[i] })),
  };
};

export const migrateExcalidraw = ({
  document,
  target,
}: StageInput): StageResult => {
  if (target.schema.element('excalidraw')) return { document };
  const builtIns = builtinsFor(target);
  const boardType = builtIns.board.board;
  const paraType = builtIns.elementType('paragraph');
  const imgType = builtIns.elementType('image');
  const brc = boardType
    ? target.schema.element(boardType)?.contentRoots[BOARD_SHAPES_SLOT]?.content
    : undefined;
  const allowed =
    brc && !brc.allowsUnknownElements ? new Set(brc.allowedElementTypes) : null;
  const usedRoots = new Set<string>();
  const usedIds = new Set<string>();
  let collected = false;
  const ensureCollected = () => {
    if (collected) return;
    collected = true;
    const visit = (nodes: readonly Descendant[]) => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        const sid = Reflect.get(n, 'shapeId');
        if (typeof sid === 'string' && sid.length) usedIds.add(sid);
        const cr = Reflect.get(n, 'childRoots');
        if (isRecord(cr)) {
          for (const rk of Object.values(cr)) {
            if (typeof rk === 'string' && rk.length) usedRoots.add(rk);
          }
        }
        visit(n.children);
      }
    };
    forEachDocumentRoot(document, (kids, root) => {
      if (root !== MAIN_ROOT_KEY) usedRoots.add(root);
      visit(kids);
    });
  };
  const addedRoots: Record<string, Value> = {};
  const converted = new Map<string, Path>();
  const migrated = mapElements(document, (input, path, root) => {
    if (input.type !== 'excalidraw') return undefined;
    const loc = `${root}[${path.join(', ')}]`;
    if (!boardType) {
      v54Fail(
        `encountered a legacy "excalidraw" element at ${loc}, which requires BaseBoardPlugin (and board shape plugins) to convert it to a board, or a custom "excalidraw" element plugin.`
      );
    }
    const authored = Reflect.get(input, 'authored') as
      | readonly AuthoredMark[]
      | undefined;
    if (
      authored?.some(
        (m) => m.kind === 'format' && (m.key === 'data' || m.key === 'width')
      )
    ) {
      v54Fail(
        `cannot keep the suggested change to the Excalidraw drawing at ${loc}, because the board it becomes has no data or width property.`
      );
    }
    ensureCollected();
    let idx = 1;
    let rk = `${boardType}:excalidraw-${idx}`;
    while (usedRoots.has(rk)) {
      idx += 1;
      rk = `${boardType}:excalidraw-${idx}`;
    }
    usedRoots.add(rk);
    const { height, shapes } = convertScene(
      allowed,
      builtIns.board,
      Reflect.get(input, 'data'),
      imgType,
      paraType,
      target,
      usedIds
    );
    addedRoots[rk] = shapes;
    converted.set(pathKey(root, path), path);
    return {
      ...withoutKeys(input, ['data', 'width']),
      childRoots: { [BOARD_SHAPES_SLOT]: rk },
      children: [drawingText(input, '')],
      height,
      type: boardType,
    };
  });
  if (!Object.keys(addedRoots).length) return { document };
  const boardPath = (root: string, path: Path) => {
    for (let d = path.length - 1; d > 0; d -= 1) {
      const b = converted.get(pathKey(root, path.slice(0, d)));
      if (b) return b;
    }
    return undefined;
  };
  return {
    document: deriveDocumentValue(migrated, {
      roots: { ...migrated.roots, ...addedRoots },
    }),
    ...mapStage(
      (pt: Point) => {
        const b = boardPath(pt.root ?? MAIN_ROOT_KEY, pt.path);
        return b
          ? {
              ...(pt.root === undefined ? {} : { root: pt.root }),
              offset: 0,
              path: [...b, 0],
            }
          : pt;
      },
      (r, p) => boardPath(r, p) ?? p
    ),
  };
};
