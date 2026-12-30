import { must } from './loom-helpers';
import { typeBit } from './tree';

export interface ContentMatch {
  readonly validEnd: boolean;
  readonly next: ReadonlyMap<string, ContentMatch>;
  readonly loop: number;
}
type Expr =
  | { readonly kind: 'name'; readonly types: readonly string[] }
  | { readonly kind: 'sequence'; readonly parts: readonly Expr[] }
  | { readonly kind: 'choice'; readonly parts: readonly Expr[] }
  | {
      readonly kind: 'repeat';
      readonly part: Expr;
      readonly min: number;
      readonly max: number;
    };
const MAX_STATES = 2000;
function parse(
  source: string,
  resolve: (name: string) => readonly string[]
): Expr {
  const tokens = source.match(/\w+|\S/g) ?? [];
  let at = 0;
  const fail = (why: string): never => {
    throw new SyntaxError(`${why} in content expression "${source}"`);
  };
  const eat = (token: string): boolean => {
    if (tokens[at] !== token) return false;
    at += 1;
    return true;
  };
  const count = (): number => {
    const token = tokens[at];
    at += 1;
    return token && /^\d+$/.test(token)
      ? Number(token)
      : fail(`Unexpected "${token}"`);
  };
  const choice = (): Expr => {
    const parts = [sequence()];
    while (eat('|')) parts.push(sequence());
    return parts.length === 1 ? must(parts[0]) : { kind: 'choice', parts };
  };
  const sequence = (): Expr => {
    const parts: Expr[] = [];
    while (at < tokens.length && tokens[at] !== ')' && tokens[at] !== '|') {
      parts.push(repeated());
    }
    if (!parts.length) fail('Empty branch');
    return parts.length === 1 ? must(parts[0]) : { kind: 'sequence', parts };
  };
  const repeated = (): Expr => {
    let part = single();
    for (;;) {
      let min = 0;
      let max = Infinity;
      if (eat('+')) min = 1;
      else if (eat('?')) max = 1;
      else if (eat('{')) {
        min = count();
        max = min;
        if (eat(',')) max = tokens[at] === '}' ? Infinity : count();
        if (!eat('}') || max < min) fail('Bad repeat');
      } else if (!eat('*')) return part;
      part = { kind: 'repeat', part, min, max };
    }
  };
  const single = (): Expr => {
    if (eat('(')) {
      const inner = choice();
      if (!eat(')')) fail('Missing )');
      return inner;
    }
    const name = tokens[at];
    at += 1;
    if (!name || !/^\w+$/.test(name)) return fail(`Unexpected "${name}"`);
    const types = resolve(name);
    return types.length
      ? { kind: 'name', types }
      : fail(`Unknown type or group "${name}"`);
  };
  const expr = choice();
  return at < tokens.length ? fail(`Unexpected "${tokens[at]}"`) : expr;
}
type State = { -readonly [K in keyof ContentMatch]: ContentMatch[K] };
/** Thompson construction. `edges[state]` holds typed edges, and `null` marks an epsilon edge. */
interface Edge {
  readonly type: string | null;
  readonly to: number;
}
function toNfa(expr: Expr): Edge[][] {
  const edges: Edge[][] = [[]];
  const state = (): number => {
    if (edges.length > MAX_STATES) {
      throw new RangeError('Content expression is too large');
    }
    return edges.push([]) - 1;
  };
  const link = (
    from: number,
    to: number,
    type: string | null = null
  ): number => {
    must(edges[from]).push({ type, to });
    return to;
  };
  const build = (node: Expr, from: number): number => {
    if (node.kind === 'name') {
      const to = state();
      for (const type of node.types) link(from, to, type);
      return to;
    }
    if (node.kind === 'sequence') {
      return node.parts.reduce((at, part) => build(part, at), from);
    }
    if (node.kind === 'choice') {
      const to = state();
      for (const part of node.parts) link(build(part, link(from, state())), to);
      return to;
    }
    let at = from;
    for (let i = 0; i < node.min; i += 1) at = build(node.part, at);
    if (node.max === Infinity) {
      const loop = link(at, state());
      link(build(node.part, loop), loop);
      return link(loop, state());
    }
    const end = state();
    link(at, end);
    for (let i = node.min; i < node.max; i += 1) {
      link((at = build(node.part, at)), end);
    }
    return end;
  };
  link(build(expr, 0), state());
  return edges;
}
export function compileContent(
  source: string,
  resolve: (name: string) => readonly string[]
): ContentMatch {
  const nfa = source.trim() ? toNfa(parse(source, resolve)) : [[]];
  const accept = nfa.length - 1;
  const closure = (states: Iterable<number>): number[] => {
    const seen = new Set(states);
    for (const from of seen) {
      for (const { type, to } of must(nfa[from])) {
        if (type === null) seen.add(to);
      }
    }
    return [...seen].sort((a, b) => a - b);
  };
  const known = new Map<string, State>();
  const explore = (states: number[]): State => {
    const key = states.join(',');
    const found = known.get(key);
    if (found) return found;
    const next = new Map<string, State>();
    const match: State = { validEnd: states.includes(accept), next, loop: 0 };
    known.set(key, match);
    const targets = new Map<string, Set<number>>();
    for (const from of states) {
      for (const { type, to } of must(nfa[from])) {
        if (type === null) continue;
        if (!targets.has(type)) targets.set(type, new Set());
        must(targets.get(type)).add(to);
      }
    }
    for (const [type, to] of targets) next.set(type, explore(closure(to)));
    return match;
  };
  const start = explore(closure([0]));
  for (const match of known.values()) markLoop(match);
  return start;
}
/** Marks states that accept the same types forever, such as the state after the first child of `block+`. */
function markLoop(match: State): void {
  const types = [...match.next.keys()];
  const seen = new Set<ContentMatch>([match]);
  for (const state of seen) {
    const same =
      state.next.size === types.length &&
      types.every((type) => state.next.has(type));
    if (!state.validEnd || !same) return;
    for (const next of state.next.values()) seen.add(next);
  }
  match.loop =
    types.reduce((mask, type) => mask | typeBit(type), 0) & 0x7f_ff_ff_ff;
}
