import { type Descendant, isElementNode, type Path } from '../core';

export interface DocumentDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly path: Path;
  readonly severity: 'error' | 'info' | 'warning';
}

export type DiagnosticRule = (
  node: Descendant,
  path: Path
) => readonly DocumentDiagnostic[];

export function collectDiagnostics(
  nodes: readonly Descendant[],
  rules: readonly DiagnosticRule[]
): DocumentDiagnostic[] {
  const out: DocumentDiagnostic[] = [];
  const walk = (list: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const path = [...prefix, i];
      for (const rule of rules) {
        out.push(...rule(node, path));
      }
      if (isElementNode(node)) {
        walk(node.children, path);
      }
    }
  };
  walk(nodes, []);
  return out;
}
