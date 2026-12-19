import type { CalcDependencyAnalysis } from './types';

/**
 * Iterative Tarjan SCC returning components in reverse finishing order
 * (dependencies before dependents). Safe on 50,000+ deep chains (zero recursion).
 */
export const computeTarjanSccs = (
  sortedNodes: readonly string[],
  getDeps: (node: string) => readonly string[]
): string[][] => {
  let nextIndex = 0;
  const indexMap = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const sccs: string[][] = [];

  type Frame = {
    deps: readonly string[];
    edgeIdx: number;
    node: string;
  };

  for (const start of sortedNodes) {
    if (indexMap.has(start)) continue;

    const callStack: Frame[] = [
      { deps: getDeps(start), edgeIdx: 0, node: start },
    ];

    indexMap.set(start, nextIndex);
    lowlink.set(start, nextIndex);
    nextIndex += 1;
    tarjanStack.push(start);
    onStack.add(start);

    while (callStack.length > 0) {
      const frame = callStack.at(-1);

      if (!frame) break;
      const { node } = frame;

      if (frame.edgeIdx < frame.deps.length) {
        const dep = frame.deps[frame.edgeIdx];

        frame.edgeIdx += 1;
        if (dep === undefined) continue;
        if (!indexMap.has(dep)) {
          indexMap.set(dep, nextIndex);
          lowlink.set(dep, nextIndex);
          nextIndex += 1;
          tarjanStack.push(dep);
          onStack.add(dep);
          callStack.push({ deps: getDeps(dep), edgeIdx: 0, node: dep });
        } else if (onStack.has(dep)) {
          const curLow = lowlink.get(node) ?? Number.POSITIVE_INFINITY;
          const depIdx = indexMap.get(dep) ?? Number.POSITIVE_INFINITY;

          if (depIdx < curLow) lowlink.set(node, depIdx);
        }
      } else {
        callStack.pop();
        const parentFrame = callStack.at(-1);

        if (parentFrame) {
          const parentLow =
            lowlink.get(parentFrame.node) ?? Number.POSITIVE_INFINITY;
          const childLow = lowlink.get(node) ?? Number.POSITIVE_INFINITY;

          if (childLow < parentLow) lowlink.set(parentFrame.node, childLow);
        }

        if (lowlink.get(node) === indexMap.get(node)) {
          const scc: string[] = [];

          while (tarjanStack.length > 0) {
            const popped = tarjanStack.pop();

            if (popped === undefined) break;
            onStack.delete(popped);
            scc.push(popped);
            if (popped === node) break;
          }
          scc.sort();
          sccs.push(scc);
        }
      }
    }
  }

  return sccs;
};

/**
 * Iterative Tarjan SCC + Kahn topological sort over an arbitrary directed dependency graph
 * (`depsByNode.get(u)` lists the nodes `u` depends on). Safe on 50,000+ deep chains (zero recursion).
 */
export const analyzeCalcDependencies = (
  nodes: readonly string[],
  depsByNode:
    | ReadonlyMap<string, ReadonlySet<string>>
    | Readonly<Record<string, readonly string[]>>
): CalcDependencyAnalysis => {
  const nodeSet = new Set(nodes);
  const sortedNodes = [...nodeSet].sort();
  const getDeps = (node: string): readonly string[] => {
    if (depsByNode instanceof Map) {
      const set = depsByNode.get(node);

      if (!set || set.size === 0) return [];
      const out: string[] = [];

      for (const d of set) {
        if (nodeSet.has(d)) out.push(d);
      }
      out.sort();

      return out;
    }

    const list = (depsByNode as Readonly<Record<string, readonly string[]>>)[
      node
    ];

    if (!list || list.length === 0) return [];
    const out: string[] = [];

    for (const d of list) {
      if (nodeSet.has(d)) out.push(d);
    }
    out.sort();

    return out;
  };

  const sccs = computeTarjanSccs(sortedNodes, getDeps);
  const cycleNodes = new Set<string>();
  const cycles: string[][] = [];

  for (const scc of sccs) {
    if (scc.length > 1) {
      cycles.push(scc);
      for (const n of scc) cycleNodes.add(n);
    } else if (scc.length === 1) {
      const [only] = scc;

      if (only !== undefined && getDeps(only).includes(only)) {
        cycles.push(scc);
        cycleNodes.add(only);
      }
    }
  }

  // Propagate `cycleBlocked` to any node that transitively depends on a cycle node,
  // and compute longest DAG depths for acyclic nodes in topological order.
  const cycleBlocked = new Set<string>(cycleNodes);
  const depths = new Map<string, number>();
  const topoOrder: string[] = [];

  for (const scc of sccs) {
    for (const node of scc) {
      const deps = getDeps(node);
      let blocked = cycleNodes.has(node);
      let maxDepDepth = -1;

      for (const dep of deps) {
        if (cycleBlocked.has(dep)) {
          blocked = true;
        }
        const depDepth = depths.get(dep);

        if (depDepth !== undefined && depDepth > maxDepDepth) {
          maxDepDepth = depDepth;
        }
      }

      if (blocked) {
        cycleBlocked.add(node);
      } else {
        depths.set(node, maxDepDepth + 1);
        topoOrder.push(node);
      }
    }
  }

  return Object.freeze({
    cycleBlocked,
    cycleNodes,
    cycles: Object.freeze(cycles.map((c) => Object.freeze(c))),
    depths,
    topoOrder: Object.freeze(topoOrder),
  });
};
