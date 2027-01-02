// What static output shows besides the content of a document. One walk over a root works it out, and both writers draw it.
import {
  type DOMPart,
  type DOMSpec,
  type Editor,
  flatText,
  isInline,
  type NodeJSON,
  span,
} from '../core';
import { engineFacet } from '../core/facets';
import type { Over, Overs, StaticLanes } from '../core/lanes';
import { recall } from '../core/recall';
import type { NodeKey } from '../core/types';
import {
  INLINE_CONTENT_TAGS,
  isUnsafeStyleAttr,
  sanitizeTag,
  VOID_TAGS,
} from '../html/engine/spec';
import { createStaticElement } from './element-writer';
import { type StaticKit, staticKitFromEditor, toStaticReactProps } from './kit';
import type { StaticReactNode } from './types';

type PlacedNode = ReturnType<Editor['state']['doc']['blocks']>[number];
type Attrs = Readonly<Record<string, string | undefined>>;
type Items = readonly StaticReactNode[];
/** A node in static output. */
export interface StaticDecoration {
  readonly attrs?: Attrs | undefined;
  /** The letters of a text, with elements around them. */
  readonly text?: Items | undefined;
  readonly before?: Items | undefined;
  readonly after?: Items | undefined;
  /** What stands for the node. */
  readonly fold?: Items | undefined;
}
interface Mark {
  readonly spec: DOMSpec;
  readonly tag: string;
  /** Marks over the same letters with one name share an element. */
  readonly name?: string;
}
/** An element for some marks. */
type Shell = readonly Mark[];
/** Where the next letters go. */
interface Hole {
  readonly into: StaticReactNode[];
  readonly isLink: boolean;
  /** The ids that marks have given to elements. Each is there once, also when its mark goes on in another element. */
  readonly ids: Set<string>;
}
/** What is over the text of a block. */
interface Line extends Pick<Hole, 'isLink'> {
  readonly overs: Overs;
  readonly marks: ReadonlyMap<DOMPart, Mark>;
  readonly folds: ReadonlyArray<
    Readonly<{ key: string; from: number; to: number }>
  >;
  readonly end: number;
}

/** The most marks around one letter that have an element each. Browsers move what is some hundred deep out of its parent. */
const DEEP = 24;

/** The attributes of several sources. An element for several marks lists what each of them says. */
export function joinAttrs(
  sources: ReadonlyArray<Attrs | undefined>,
  isList = false
): Record<string, string> {
  const said = new Map<string, Set<string>>();
  for (const attrs of sources) {
    for (const [given, value] of Object.entries(attrs ?? {})) {
      const name = given.toLowerCase();
      const all = said.get(name);
      if (value === undefined) continue;
      if (name === 'style' && isUnsafeStyleAttr(value)) continue;
      // An element has one of these, whatever the marks say.
      if (isList && all && /^(id|href)$/.test(name)) continue;
      if (all && (isList || /^(class|style)$/.test(name))) all.add(value);
      else said.set(name, new Set([value]));
    }
  }
  return Object.fromEntries(
    [...said].map(([name, all]) => [
      name,
      [...all].join(name === 'style' ? ';' : ' '),
    ])
  );
}
const holesIn = ({ children = [0] }: DOMSpec): number =>
  children.reduce<number>(
    (sum, child) =>
      sum + (child === 0 ? 1 : typeof child === 'string' ? 0 : holesIn(child)),
    0
  );
/** The tag of a spec, if it can stand in a line and hold what it has to. */
const nameOf = (spec: DOMSpec) => {
  const tag = sanitizeTag(spec.tag, 'span');
  return INLINE_CONTENT_TAGS.has(tag) && !(VOID_TAGS.has(tag) && holesIn(spec))
    ? tag
    : 'span';
};
/** The view refuses the same specs. */
function markOf(spec: DOMSpec, name?: string): Mark {
  const holes = holesIn(spec);
  if (holes !== 1) {
    throw new TypeError(holes ? 'Duplicate content hole' : 'Missing text hole');
  }
  return { spec, tag: nameOf(spec), ...(name && { name }) };
}
function shellsOf(marks: readonly Mark[]): readonly Shell[] {
  const shells = new Map<unknown, Mark[]>();
  for (const mark of marks) {
    const name = mark.name ?? (marks.length > DEEP ? mark.tag : mark);
    const shell = shells.get(name);
    if (shell) shell.push(mark);
    else shells.set(name, [mark]);
  }
  return [...shells.values()];
}
/** Adds an element, and returns the place in it. A link in another one would end that. */
function enter({ ids, into, isLink }: Hole, tag: string, given: Attrs): Hole {
  const { id } = given;
  const attrs = id && ids.has(id) ? { ...given, id: undefined } : given;
  if (id) ids.add(id);
  const inner: StaticReactNode[] = [];
  const name = tag === 'a' && isLink ? 'span' : tag;
  into.push(
    createStaticElement(
      name,
      toStaticReactProps(attrs, undefined, undefined),
      VOID_TAGS.has(name) ? undefined : inner,
      `${into.length}`
    )
  );
  return { ids, into: inner, isLink: isLink || name === 'a' };
}
/** Draws what a spec has in it, and returns the place for its content. */
function fill({ children = [0] }: DOMSpec, at: Hole): Hole {
  let hole = at;
  for (const child of children) {
    if (child === 0) {
      if (children.length === 1) return at;
      hole = { ...at, into: [] };
      at.into.push(hole.into);
    } else if (typeof child === 'string') at.into.push(child);
    else {
      const inner = fill(child, enter(at, nameOf(child), child.attrs ?? {}));
      if (holesIn(child)) hole = inner;
    }
  }
  return hole;
}
function open(shell: Shell, at: Hole): Hole {
  const specs = shell.map(({ spec }) => spec);
  let hole = enter(at, shell[0]?.tag ?? 'span', {
    'data-editor-decoration': 'true',
    ...joinAttrs(
      specs.map(({ attrs }) => attrs),
      true
    ),
  });
  // Links go to an id, so each one needs an element.
  for (const id of specs.flatMap(({ attrs }) => attrs?.id ?? [])) {
    if (!at.ids.has(id)) enter(hole, 'span', { id });
  }
  for (const spec of specs) hole = fill(spec, hole);
  return hole;
}

/** Reads what decorates a root, by the path of each node. Nothing is returned for an editor that nothing decorates. */
export function decorateStatic(
  editor: Editor | undefined,
  kit: StaticKit | undefined,
  rootName = 'main',
  isSplit = false
): ((path: readonly number[]) => StaticDecoration | undefined) | undefined {
  if (!editor) return undefined;
  const { plugins } = kit ?? staticKitFromEditor(editor);
  const engine = plugins.getFacet(engineFacet);
  if (!engine) return undefined;
  const { state } = editor;
  const root = rootName === 'main' ? undefined : rootName;
  const found = new Map<string, StaticDecoration>();
  const shown = new Set<string>();
  const ids = new Set<string>();
  /** Places for what has a key. Each is there once, however many blocks and texts it goes over. */
  const hosts = (kind: string, keys: readonly string[] = [], tag = 'span') => {
    const items = keys.flatMap((key) => {
      const id = `${kind}:${key}`;
      if (shown.has(id)) return [];
      shown.add(id);
      const attrs = {
        'data-editor-decoration': 'true',
        'data-editor-decoration-kind': kind,
        'data-editor-decoration-key': key,
      };
      return createStaticElement(tag, attrs, null, id);
    });
    return items.length || kind === 'replace' ? items : undefined;
  };
  const lineOf = (
    { node, pos, size }: PlacedNode,
    parts: readonly DOMPart[],
    lights: ReturnType<StaticLanes['lights']>
  ): Line => {
    const marks = new Map<DOMPart, Mark>();
    const text = flatText(state, node);
    /** A place in the line that is not within a letter. */
    const place = (given: number, by: number) => {
      const at = Math.min(Math.max(Math.trunc(given), 0), size - 2);
      const isIn = /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(
        text.slice(at, at + 2)
      );
      return isIn ? at + by : at;
    };
    const cut = <T extends Readonly<{ from: number; to: number }>>(
      part: T
    ) => ({
      ...part,
      from: place(part.from, -1),
      to: place(part.to, 1),
    });
    const all = parts.flatMap((part): readonly DOMPart[] => {
      if (part.kind === 'widget') {
        return part.block ? [] : [{ ...part, at: place(part.at, -1) }];
      }
      if (part.kind === 'node') return [];
      const own = cut(part);
      if (own.kind === 'mark') marks.set(own, markOf(own.spec));
      return [own];
    });
    for (const light of engine.onPaper(lights)) {
      const { channel, key, print: tag } = light;
      // Static output never has the focus.
      if (light.visibility === 'focused') continue;
      const attrs = {
        'data-highlight': channel,
        ...(key && { 'data-highlight-key': encodeURIComponent(key) }),
      };
      const spec = { tag, attrs };
      const own = cut({ ...light, kind: 'mark', spec } as const);
      marks.set(own, markOf(spec, `${tag} ${channel}`));
      all.push(own);
    }
    return {
      overs: new engine.Overs(all, pos + 1),
      marks,
      folds: all.flatMap((part) => {
        if (part.kind !== 'replace') return [];
        const { from, key, to } = part;
        return { key, from: from + pos + 1, to: to + pos + 1 };
      }),
      end: pos + size - 1,
      isLink: false,
    };
  };
  const write = (
    { node, pos, size }: PlacedNode,
    { end: last, folds, isLink, marks, overs }: Line
  ): StaticDecoration | undefined => {
    const text = node.text as string;
    const end = pos + size;
    const top: Hole = { ids, into: [], isLink };
    let opened: ReadonlyArray<readonly [shell: Shell, hole: Hole]> = [];
    let hasLetters = false;
    const put = (items: Items = [], over: readonly Mark[] = []) => {
      if (!items.length) return;
      const shells = shellsOf(over);
      const other = shells.findIndex((shell, i) => {
        const was = opened[i]?.[0];
        return (
          was?.length !== shell.length ||
          shell.some((mark, k) => mark !== was[k])
        );
      });
      opened = opened.slice(0, other === -1 ? shells.length : other);
      for (const shell of shells.slice(opened.length)) {
        const at = opened.at(-1)?.[1] ?? top;
        opened = [...opened, [shell, open(shell, at)]];
      }
      (opened.at(-1)?.[1] ?? top).into.push(...items);
    };
    const marksIn = (over: readonly Over[]) =>
      over.flatMap(({ part }) => marks.get(part) ?? []);
    /** Places for what has no letters, in the marks that hold such things too. */
    const putHosts = (items: Items | undefined, at: number) => {
      put(
        items,
        marksIn(
          overs.all.filter(
            ({ from, to }) => from <= at && (at < to || to === last)
          )
        )
      );
    };
    const putText = (from: number, to: number, over?: readonly Mark[]) => {
      const letters = text.slice(from, to);
      const attrs = {
        'data-editor-end': to,
        'data-editor-start': from,
        'data-editor-string': 'true',
      };
      const item = isSplit
        ? createStaticElement('span', attrs, letters || '\uFEFF', `s${from}`)
        : letters;
      hasLetters = true;
      put([item], over);
    };
    for (const [a, b, over] of overs.pieces(pos, end)) {
      putHosts(hosts('widget', overs.widgets.get(a)), a);
      const fold = folds.find(({ from, to }) => from <= a && a < to);
      if (fold) putHosts(hosts('replace', [fold.key]), a);
      else putText(a - pos, b - pos, marksIn(over));
    }
    putHosts(hosts('widget', overs.widgets.get(end)), end);
    if (!text) putText(0, 0);
    const { into } = top;
    if (into.length === 1 && into[0] === text) return undefined;
    return hasLetters ? { text: into } : { fold: into };
  };
  /** The parts that blocks get from the whole state. */
  const wide = new Map<NodeKey, DOMPart[]>();
  const walk = (
    lanes: StaticLanes,
    at: PlacedNode,
    path: string,
    up?: NodeJSON,
    line?: Line
  ): void => {
    const { key, node, pos, size } = at;
    const keep = (now: StaticDecoration = {}) => {
      if (Object.values(now).some(Boolean)) found.set(path, now);
    };
    if (!node.children) {
      if (line) keep(write(at, line));
      return;
    }
    const parts = lanes.parts(wide.get(key) ?? [], node, up);
    const attrs = joinAttrs(
      parts.flatMap((part) =>
        part.kind === 'node' ? [part.attrs, { class: part.class }] : []
      )
    );
    const own = { attrs: Object.keys(attrs).length ? attrs : undefined };
    if (isInline(state, node)) {
      const widgets = (place: number) =>
        hosts('widget', line?.overs.widgets.get(place));
      const fold = line?.folds.find(
        ({ from, to }) => from <= pos && pos + size <= to
      );
      const now = {
        ...own,
        before: widgets(pos),
        fold: fold && hosts('replace', [fold.key]),
      };
      const isLink = line?.isLink || typeof node.url === 'string';
      if (!fold) each(lanes, at, path, line && { ...line, isLink });
      keep({ ...now, after: widgets(pos + size) });
      return;
    }
    const beside = (isBehind: boolean) =>
      hosts(
        'widget',
        parts.flatMap((part) =>
          part.kind === 'widget' && part.block && !!part.at === isBehind
            ? part.key
            : []
        ),
        'div'
      );
    const fold = parts.find((part) => part.kind === 'replace' && part.block);
    const before = beside(false);
    if (!fold) {
      const lights = lanes.lights(node, key, up);
      const isBare =
        !lights.length &&
        parts.every((part) => part.kind === 'node' || 'block' in part);
      each(lanes, at, path, isBare ? undefined : lineOf(at, parts, lights));
    }
    keep({
      ...own,
      before,
      fold:
        fold && 'key' in fold ? hosts('replace', [fold.key], 'div') : undefined,
      after: beside(true),
    });
  };
  const each = (
    lanes: StaticLanes,
    at: PlacedNode,
    path: string,
    line?: Line
  ) => {
    const inside = at.inside();
    for (const [i, child] of inside.entries()) {
      walk(lanes, child, `${path},${i}`, at.node, line);
    }
    // The empty text of an empty element has no place of its own.
    if (line && !inside.length) {
      const empty = { ...at, node: { text: '' }, pos: at.pos + 1, size: 0 };
      walk(lanes, empty, `${path},0`, at.node, line);
    }
  };
  const view = { editor, root, scope: { editor }, readOnly: () => true };
  engine.readOnce(view, plugins, (lanes) => {
    const whole = span(0, state.doc.size(root), root);
    lanes.survey(state, [whole], (key, part) => {
      recall(wide, key, () => []).push(part);
    });
    for (const [i, at] of state.doc.blocks(whole).entries()) {
      walk(lanes, at, `${i}`);
    }
  });
  return found.size ? (path) => found.get(`${path}`) : undefined;
}
/** Draws a node between what stands beside it, or what stands for it. */
export function drawAround<T>(
  around: StaticDecoration | undefined,
  print: (items: Items | undefined) => T,
  draw: () => T
): T | T[] {
  const { after, before, fold } = around ?? {};
  return fold || before || after
    ? [print(before), fold ? print(fold) : draw(), print(after)]
    : draw();
}
