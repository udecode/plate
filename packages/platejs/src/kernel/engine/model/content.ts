import { recall } from '../../model/types';
import { must } from './loom-helpers';
import { typeBit } from './tree';

export interface ContentMatch {
  readonly validEnd: boolean;
  readonly next: ReadonlyMap<string, ContentMatch>;
  readonly loop: bigint;
}
/** `edges[state]` holds typed edges, and `null` marks an edge that takes no child. */
interface Edge {
  readonly type: string | null;
  readonly to: number;
}
/** Adds the states of a part after a state, and returns the last one of them. */
type Part = (from: number) => number;
const MAX_STATES = 2000;
/** Reads an expression into a Thompson construction. */
function parse(
  source: string,
  resolve: (name: string) => readonly string[]
): Edge[][] {
  const edges: Edge[][] = [[]];
  const state = (): number => {
    if (edges.length > MAX_STATES) {
      throw new RangeError('Content expression is too large');
    }
    return edges.push([]) - 1;
  };
  const link = (
    from: number,
    to = state(),
    type: string | null = null
  ): number => {
    must(edges[from]).push({ type, to });
    return to;
  };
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
  const choice = (): Part => {
    const parts = [sequence()];
    while (eat('|')) parts.push(sequence());
    if (parts.length === 1) return must(parts[0]);
    return (from) => {
      const to = state();
      for (const part of parts) link(part(link(from)), to);
      return to;
    };
  };
  const sequence = (): Part => {
    const parts: Part[] = [];
    while (at < tokens.length && tokens[at] !== ')' && tokens[at] !== '|') {
      parts.push(repeated());
    }
    if (!parts.length) fail('Empty branch');
    return (from) => parts.reduce((last, part) => part(last), from);
  };
  const repeated = (): Part => {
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
      const once = part;
      part = (from) => {
        let last = from;
        for (let i = 0; i < min; i += 1) last = once(last);
        const end = link(last);
        if (max === Infinity) {
          link(once(end), end);
          return link(end);
        }
        for (let i = min; i < max; i += 1) link((last = once(last)), end);
        return end;
      };
    }
  };
  const single = (): Part => {
    if (eat('(')) {
      const inner = choice();
      if (!eat(')')) fail('Missing )');
      return inner;
    }
    const name = tokens[at];
    at += 1;
    if (!name || !/^\w+$/.test(name)) return fail(`Unexpected "${name}"`);
    const types = resolve(name);
    if (!types.length) fail(`Unknown type or group "${name}"`);
    return (from) => {
      const to = state();
      for (const type of types) link(from, to, type);
      return to;
    };
  };
  const whole = choice();
  if (at < tokens.length) fail(`Unexpected "${tokens[at]}"`);
  link(whole(0));
  return edges;
}
type State = { -readonly [K in keyof ContentMatch]: ContentMatch[K] };
export function compileContent(
  source: string,
  resolve: (name: string) => readonly string[]
): ContentMatch {
  const nfa = source.trim() ? parse(source, resolve) : [[]];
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
    const match: State = { validEnd: states.includes(accept), next, loop: 0n };
    known.set(key, match);
    const targets = new Map<string, Set<number>>();
    for (const from of states) {
      for (const { type, to } of must(nfa[from])) {
        if (type !== null) recall(targets, type, () => new Set()).add(to);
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
  match.loop = types.reduce((mask, type) => mask | typeBit(type), 0n);
}
