import { escapeXmlText } from '../safety/untrusted';
import {
  validateExplainerDiagramSource,
  splitMermaidStatements,
  FORBIDDEN_KEYS,
} from './source-validation';
import { escapeXmlAttr, svgToSafeDataUrl } from './svg';

// Deterministic Mermaid Flowchart AST, Status Tinting, Sync SVG Renderer & Board Sync

/** Allowed mermaid flow direction values ('BT' | 'LR' | 'RL' | 'TB' | 'TD') in the live explainer diagram, SVG, and binding engine. */
export type MermaidFlowDirection = 'BT' | 'LR' | 'RL' | 'TB' | 'TD';

/** Allowed mermaid node shape values ('diamond' | 'pill' | 'rect' | 'round') in the live explainer diagram, SVG, and binding engine. */
export type MermaidNodeShape = 'diamond' | 'pill' | 'rect' | 'round';

/** Allowed mermaid edge style values ('dashed' | 'solid' | 'thick') in the live explainer diagram, SVG, and binding engine. */
export type MermaidEdgeStyle = 'dashed' | 'solid' | 'thick';

/** Structured payload carrying `className`, `id`, `label`, `shape` for the live explainer diagram, SVG, and binding engine. */
export type MermaidFlowNode = Readonly<{
  className?: string;
  id: string;
  label: string;
  shape: MermaidNodeShape;
}>;

/** Structured payload carrying `from`, `label`, `style`, `to` for the live explainer diagram, SVG, and binding engine. */
export type MermaidFlowEdge = Readonly<{
  from: string;
  label?: string;
  style: MermaidEdgeStyle;
  to: string;
}>;

/** Structured payload carrying `caption`, `index`, `nodeIds`, `title` for the live explainer diagram, SVG, and binding engine. */
export type MermaidWalkthroughStep = Readonly<{
  caption: string;
  index: number;
  nodeIds: readonly string[];
  title: string;
}>;

/** Structured payload carrying `classDefs`, `direction`, `edges`, `nodes`, `steps` for the live explainer diagram, SVG, and binding engine. */
export type MermaidFlowchartAst = Readonly<{
  classDefs: Readonly<Record<string, string>>;
  direction: MermaidFlowDirection;
  edges: readonly MermaidFlowEdge[];
  nodes: readonly MermaidFlowNode[];
  steps: readonly MermaidWalkthroughStep[];
}>;

const HEADER_RE = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i;

const STEP_COMMENT_RE = /^%%\s*step(?:\s*\d+)?\s*:\s*(.+)$/i;

const CLASS_DEF_RE = /^classDef\s+([A-Za-z_][A-Za-z0-9_-]*)\s+(.+)$/;

const CLASS_ASSIGN_RE =
  /^class\s+([A-Za-z0-9_,-]+)\s+([A-Za-z_][A-Za-z0-9_-]*)$/;

const EDGE_OP_RE =
  /^(.+?)\s*(?:-->\|([^|]+)\||-\.->\|([^|]+)\||==>\|([^|]+)\||--\s+([^->]+?)\s+-->|-->|-\.->|==>)\s*(.+)$/;

const parseNodeToken = (
  rawToken: string
): Readonly<{
  className?: string;
  id: string;
  label?: string;
  shape?: MermaidNodeShape;
}> | null => {
  let token = rawToken.trim();
  if (!token) return null;

  let className: string | undefined;
  const classMatch = token.match(/:::([A-Za-z_][A-Za-z0-9_-]*)$/);
  if (classMatch) {
    className = classMatch[1];
    token = token.slice(0, classMatch.index).trim();
  }

  const idMatch = token.match(/^([A-Za-z_][A-Za-z0-9_-]*)(.*)$/);
  if (!idMatch) return null;
  const id = idMatch[1];
  const rest = idMatch[2].trim();

  if (!rest) {
    return { ...(className ? { className } : {}), id };
  }

  const unquote = (s: string) => {
    const t = s.trim();
    if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
      return t.slice(1, -1);
    }
    return t;
  };

  if (rest.startsWith('([') && rest.endsWith('])')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(2, -2)),
      shape: 'pill',
    };
  }
  if (rest.startsWith('((') && rest.endsWith('))')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(2, -2)),
      shape: 'pill',
    };
  }
  if (rest.startsWith('[') && rest.endsWith(']')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(1, -1)),
      shape: 'rect',
    };
  }
  if (rest.startsWith('(') && rest.endsWith(')')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(1, -1)),
      shape: 'round',
    };
  }
  if (rest.startsWith('{') && rest.endsWith('}')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(1, -1)),
      shape: 'diamond',
    };
  }
  return { ...(className ? { className } : {}), id };
};

/** Canonical parse mermaid flowchart constant defined for the live explainer diagram, SVG, and binding engine. */
export const parseMermaidFlowchart = (
  source: string
): MermaidFlowchartAst | null => {
  const check = validateExplainerDiagramSource(source, 'mermaid');
  if (!check.ok) return null;

  const lines = source.split(/\r?\n/);
  let direction: MermaidFlowDirection | null = null;
  const nodeOrder: string[] = [];
  const nodeMap = new Map<
    string,
    { className?: string; id: string; label: string; shape: MermaidNodeShape }
  >();
  const edges: MermaidFlowEdge[] = [];
  const classDefs: Record<string, string> = Object.create(null);
  const steps: MermaidWalkthroughStep[] = [];

  const ensureNode = (
    parsed: Readonly<{
      className?: string;
      id: string;
      label?: string;
      shape?: MermaidNodeShape;
    }>
  ) => {
    const existing = nodeMap.get(parsed.id);
    if (existing) {
      if (parsed.label !== undefined) existing.label = parsed.label;
      if (parsed.shape !== undefined) existing.shape = parsed.shape;
      if (parsed.className !== undefined) existing.className = parsed.className;
      return;
    }
    nodeOrder.push(parsed.id);
    nodeMap.set(parsed.id, {
      ...(parsed.className ? { className: parsed.className } : {}),
      id: parsed.id,
      label: parsed.label ?? parsed.id,
      shape: parsed.shape ?? 'rect',
    });
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const stepMatch = trimmed.match(STEP_COMMENT_RE);
    if (stepMatch) {
      const payload = stepMatch[1].trim();
      const segments = payload.split('|').map((s) => s.trim());
      if (segments.length >= 3 && /^nodes\s*:/i.test(segments[1])) {
        const nodeIds = segments[1]
          .replace(/^nodes\s*:/i, '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        steps.push({
          caption: segments.slice(2).join(' | '),
          index: steps.length,
          nodeIds,
          title: segments[0],
        });
      } else if (segments.length === 2 && /^nodes\s*:/i.test(segments[0])) {
        const nodeIds = segments[0]
          .replace(/^nodes\s*:/i, '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        steps.push({
          caption: segments[1],
          index: steps.length,
          nodeIds,
          title: `Step ${steps.length + 1}`,
        });
      } else {
        steps.push({
          caption: payload,
          index: steps.length,
          nodeIds: [],
          title: `Step ${steps.length + 1}`,
        });
      }
      continue;
    }

    if (trimmed.startsWith('%%')) continue;

    if (!direction) {
      const headerMatch = trimmed.match(HEADER_RE);
      if (headerMatch) {
        direction = headerMatch[1].toUpperCase() as MermaidFlowDirection;
        continue;
      }
      return null;
    }

    for (const stmt of splitMermaidStatements(trimmed)) {
      const s = stmt.trim();
      if (!s || s === 'end' || s.startsWith('subgraph ')) continue;

      const classDefMatch = s.match(CLASS_DEF_RE);
      if (classDefMatch) {
        const cls = classDefMatch[1];
        if (!FORBIDDEN_KEYS.has(cls)) {
          classDefs[cls] = classDefMatch[2].trim();
        }
        continue;
      }

      const classAssignMatch = s.match(CLASS_ASSIGN_RE);
      if (classAssignMatch) {
        const targetIds = classAssignMatch[1]
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);
        const cls = classAssignMatch[2];
        for (const id of targetIds) {
          const existing = nodeMap.get(id);
          if (existing) {
            existing.className = cls;
          } else {
            ensureNode({ className: cls, id });
          }
        }
        continue;
      }

      const edgeMatch = s.match(EDGE_OP_RE);
      if (edgeMatch) {
        const fromParsed = parseNodeToken(edgeMatch[1]);
        const toParsed = parseNodeToken(edgeMatch[6]);
        if (fromParsed && toParsed) {
          ensureNode(fromParsed);
          ensureNode(toParsed);
          const edgeLabel = (
            edgeMatch[2] ??
            edgeMatch[3] ??
            edgeMatch[4] ??
            edgeMatch[5]
          )?.trim();
          const style: MermaidEdgeStyle = s.includes('-.->')
            ? 'dashed'
            : s.includes('==>')
              ? 'thick'
              : 'solid';
          edges.push({
            from: fromParsed.id,
            ...(edgeLabel ? { label: edgeLabel } : {}),
            style,
            to: toParsed.id,
          });
          continue;
        }
      }

      const singleNode = parseNodeToken(s);
      if (singleNode) {
        ensureNode(singleNode);
      }
    }
  }

  if (!direction) return null;

  return {
    classDefs,
    direction,
    edges,
    nodes: nodeOrder.flatMap((id) => {
      const node = nodeMap.get(id);
      return node ? [node] : [];
    }),
    steps,
  };
};

const formatMermaidNode = (node: MermaidFlowNode): string => {
  const safeLabel = node.label.replaceAll('"', "'").replaceAll('\n', ' ');
  switch (node.shape) {
    case 'diamond': {
      return `${node.id}{"${safeLabel}"}`;
    }
    case 'pill': {
      return `${node.id}(["${safeLabel}"])`;
    }
    case 'round': {
      return `${node.id}("${safeLabel}")`;
    }
    default: {
      return `${node.id}["${safeLabel}"]`;
    }
  }
};

/** Canonical serialize mermaid flowchart constant defined for the live explainer diagram, SVG, and binding engine. */
export const serializeMermaidFlowchart = (ast: MermaidFlowchartAst): string => {
  const lines: string[] = [`flowchart ${ast.direction}`];
  for (const step of ast.steps) {
    lines.push(
      `  %% step: ${step.title} | nodes: ${step.nodeIds.join(',')} | ${step.caption}`
    );
  }
  for (const node of ast.nodes) {
    lines.push(`  ${formatMermaidNode(node)}`);
  }
  for (const edge of ast.edges) {
    const arrow =
      edge.style === 'dashed' ? '-.->' : edge.style === 'thick' ? '==>' : '-->';
    if (edge.label) {
      const safeEdgeLabel = edge.label
        .replaceAll('|', '/')
        .replaceAll('\n', ' ');
      lines.push(`  ${edge.from} ${arrow}|${safeEdgeLabel}| ${edge.to}`);
    } else {
      lines.push(`  ${edge.from} ${arrow} ${edge.to}`);
    }
  }
  for (const [cls, spec] of Object.entries(ast.classDefs)) {
    lines.push(`  classDef ${cls} ${spec}`);
  }
  const byClass = new Map<string, string[]>();
  for (const node of ast.nodes) {
    if (!node.className) continue;
    const list = byClass.get(node.className) ?? [];
    list.push(node.id);
    byClass.set(node.className, list);
  }
  for (const [cls, ids] of byClass.entries()) {
    lines.push(`  class ${ids.join(',')} ${cls}`);
  }
  return lines.join('\n');
};

/** Allowed explainer status tone values ('default' | 'error' | 'info' | 'ok' | 'warn') in the live explainer diagram, SVG, and binding engine. */
export type ExplainerStatusTone = 'default' | 'error' | 'info' | 'ok' | 'warn';

/** Canonical normalize explainer status tone constant defined for the live explainer diagram, SVG, and binding engine. */
export const normalizeExplainerStatusTone = (
  rawStatus: unknown
): ExplainerStatusTone => {
  if (typeof rawStatus !== 'string') return 'default';
  const s = rawStatus.trim().toLowerCase();
  if (
    s === 'ok' ||
    s === 'healthy' ||
    s === 'done' ||
    s === 'pass' ||
    s === 'passed' ||
    s === 'live' ||
    s === 'green' ||
    s === 'ready'
  ) {
    return 'ok';
  }
  if (
    s === 'warn' ||
    s === 'warning' ||
    s === 'degraded' ||
    s === 'in_progress' ||
    s === 'in progress' ||
    s === 'amber' ||
    s === 'pending'
  ) {
    return 'warn';
  }
  if (
    s === 'error' ||
    s === 'critical' ||
    s === 'blocked' ||
    s === 'failed' ||
    s === 'down' ||
    s === 'red'
  ) {
    return 'error';
  }
  if (s === 'info' || s === 'active' || s === 'blue' || s === 'running') {
    return 'info';
  }
  return 'default';
};

export const STATUS_CLASS_DEFS: Readonly<
  Record<Exclude<ExplainerStatusTone, 'default'>, string>
> = {
  error: 'fill:#fef2f2,stroke:#dc2626,color:#991b1b',
  info: 'fill:#eff6ff,stroke:#2563eb,color:#1e40af',
  ok: 'fill:#ecfdf5,stroke:#059669,color:#065f46',
  warn: 'fill:#fffbeb,stroke:#d97706,color:#92400e',
};

/**
 * Apply status tones from a Plate `Records` table (`{ [nodeId]: statusString }`)
 * onto a Mermaid flowchart source by setting `classDef` and `class` assignments.
 */
export const applyRecordsStatusToMermaid = (
  source: string,
  nodeStatuses: Readonly<Record<string, unknown>>
): string => {
  const ast = parseMermaidFlowchart(source);
  if (!ast) return source;

  const nextClassDefs: Record<string, string> = { ...ast.classDefs };
  const nextNodes = ast.nodes.map((node) => {
    const raw = Object.hasOwn(nodeStatuses, node.id)
      ? nodeStatuses[node.id]
      : Object.hasOwn(nodeStatuses, node.label)
        ? nodeStatuses[node.label]
        : undefined;
    if (raw === undefined) return node;
    const tone = normalizeExplainerStatusTone(raw);
    if (tone === 'default') return node;
    const cls = `status_${tone}`;
    nextClassDefs[cls] = STATUS_CLASS_DEFS[tone];
    return { ...node, className: cls };
  });

  return serializeMermaidFlowchart({
    ...ast,
    classDefs: nextClassDefs,
    nodes: nextNodes,
  });
};

const TONE_PALETTE_LIGHT: Readonly<
  Record<
    ExplainerStatusTone,
    Readonly<{ fill: string; stroke: string; text: string }>
  >
> = {
  default: { fill: '#f8fafc', stroke: '#cbd5e1', text: '#0f172a' },
  error: { fill: '#fef2f2', stroke: '#dc2626', text: '#991b1b' },
  info: { fill: '#eff6ff', stroke: '#2563eb', text: '#1e40af' },
  ok: { fill: '#ecfdf5', stroke: '#059669', text: '#065f46' },
  warn: { fill: '#fffbeb', stroke: '#d97706', text: '#92400e' },
};

const TONE_PALETTE_DARK: Readonly<
  Record<
    ExplainerStatusTone,
    Readonly<{ fill: string; stroke: string; text: string }>
  >
> = {
  default: { fill: '#1e293b', stroke: '#475569', text: '#f8fafc' },
  error: { fill: '#450a0a', stroke: '#ef4444', text: '#fecaca' },
  info: { fill: '#172554', stroke: '#3b82f6', text: '#bfdbfe' },
  ok: { fill: '#064e3b', stroke: '#10b981', text: '#a7f3d0' },
  warn: { fill: '#451a03', stroke: '#f59e0b', text: '#fde68a' },
};

export const resolveNodeTone = (
  node: MermaidFlowNode,
  nodeStatuses?: Readonly<Record<string, unknown>>
): ExplainerStatusTone => {
  if (nodeStatuses) {
    const raw = Object.hasOwn(nodeStatuses, node.id)
      ? nodeStatuses[node.id]
      : Object.hasOwn(nodeStatuses, node.label)
        ? nodeStatuses[node.label]
        : undefined;
    if (raw !== undefined) {
      const tone = normalizeExplainerStatusTone(raw);
      if (tone !== 'default') return tone;
    }
  }
  if (node.className) {
    const stripped = node.className.replace(/^status_/, '');
    const tone = normalizeExplainerStatusTone(stripped);
    if (tone !== 'default') return tone;
  }
  return 'default';
};

/** Structured payload carrying `activeStep`, `nodeStatuses`, `theme` for the live explainer diagram, SVG, and binding engine. */
export type RenderMermaidFlowchartSvgOptions = Readonly<{
  activeStep?: number | null;
  nodeStatuses?: Readonly<Record<string, unknown>>;
  theme?: 'dark' | 'light';
}>;

/**
 * Pure, synchronous, zero-dependency Mermaid flowchart renderer emitting
 * canonical allowlisted SVG with layered DAG layout, status tinting, and
 * active walkthrough step highlighting. Safe for live React, zero-JS RSC,
 * `CodeBlockDiagramStatic`, and `@plate-pro/deck`.
 */
export const renderMermaidFlowchartSvg = (
  source: string,
  options?: RenderMermaidFlowchartSvgOptions
):
  | Readonly<{
      activeStepInfo: MermaidWalkthroughStep | null;
      ast: MermaidFlowchartAst;
      ok: true;
      svg: string;
      url: string;
    }>
  | Readonly<{ ok: false; reason: string }> => {
  const check = validateExplainerDiagramSource(source, 'mermaid');
  if (!check.ok) return check;
  const ast = parseMermaidFlowchart(source);
  if (!ast || ast.nodes.length === 0) {
    return {
      ok: false,
      reason: 'Diagram source is not a supported Mermaid flowchart.',
    };
  }

  const horizontal = ast.direction === 'LR' || ast.direction === 'RL';
  const reversed = ast.direction === 'RL' || ast.direction === 'BT';
  const dark = options?.theme === 'dark';
  const palette = dark ? TONE_PALETTE_DARK : TONE_PALETTE_LIGHT;

  // Compute topological layers (BFS longest path with cycle guard)
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const node of ast.nodes) {
    inDegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of ast.edges) {
    outgoing.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const layerByNode = new Map<string, number>();
  const queue: string[] = [];
  for (const node of ast.nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      layerByNode.set(node.id, 0);
      queue.push(node.id);
    }
  }
  if (queue.length === 0) {
    layerByNode.set(ast.nodes[0].id, 0);
    queue.push(ast.nodes[0].id);
  }

  let visitedOps = 0;
  const maxOps = ast.nodes.length * (ast.edges.length + 2) + 32;
  while (queue.length > 0 && visitedOps < maxOps) {
    visitedOps += 1;
    const current = queue.shift();
    if (current === undefined) break;
    const currentLayer = layerByNode.get(current) ?? 0;
    for (const next of outgoing.get(current) ?? []) {
      const nextLayer = Math.min(ast.nodes.length, currentLayer + 1);
      if ((layerByNode.get(next) ?? -1) < nextLayer) {
        layerByNode.set(next, nextLayer);
        queue.push(next);
      }
    }
  }

  let maxLayer = 0;
  for (const node of ast.nodes) {
    const l = layerByNode.get(node.id) ?? 0;
    if (!layerByNode.has(node.id)) layerByNode.set(node.id, 0);
    if (l > maxLayer) maxLayer = l;
  }

  const layers: MermaidFlowNode[][] = Array.from(
    { length: maxLayer + 1 },
    () => []
  );
  for (const node of ast.nodes) {
    const rawLayer = layerByNode.get(node.id) ?? 0;
    const targetLayer = reversed ? maxLayer - rawLayer : rawLayer;
    layers[targetLayer].push(node);
  }

  const nodeW = 156;
  const nodeH = 52;
  const gapX = horizontal ? 76 : 44;
  const gapY = horizontal ? 36 : 64;
  const pad = 28;

  const maxPerLayer = Math.max(1, ...layers.map((l) => l.length));
  const totalWidth = horizontal
    ? pad * 2 + layers.length * nodeW + Math.max(0, layers.length - 1) * gapX
    : pad * 2 + maxPerLayer * nodeW + Math.max(0, maxPerLayer - 1) * gapX;
  const totalHeight = horizontal
    ? pad * 2 + maxPerLayer * nodeH + Math.max(0, maxPerLayer - 1) * gapY
    : pad * 2 + layers.length * nodeH + Math.max(0, layers.length - 1) * gapY;

  const boxById = new Map<
    string,
    Readonly<{
      cx: number;
      cy: number;
      h: number;
      w: number;
      x: number;
      y: number;
    }>
  >();

  for (let l = 0; l < layers.length; l += 1) {
    const group = layers[l];
    if (horizontal) {
      const groupHeight =
        group.length * nodeH + Math.max(0, group.length - 1) * gapY;
      const startY = (totalHeight - groupHeight) / 2;
      const x = pad + l * (nodeW + gapX);
      for (let i = 0; i < group.length; i += 1) {
        const y = startY + i * (nodeH + gapY);
        boxById.set(group[i].id, {
          cx: x + nodeW / 2,
          cy: y + nodeH / 2,
          h: nodeH,
          w: nodeW,
          x,
          y,
        });
      }
    } else {
      const groupWidth =
        group.length * nodeW + Math.max(0, group.length - 1) * gapX;
      const startX = (totalWidth - groupWidth) / 2;
      const y = pad + l * (nodeH + gapY);
      for (let i = 0; i < group.length; i += 1) {
        const x = startX + i * (nodeW + gapX);
        boxById.set(group[i].id, {
          cx: x + nodeW / 2,
          cy: y + nodeH / 2,
          h: nodeH,
          w: nodeW,
          x,
          y,
        });
      }
    }
  }

  const activeStepIdx =
    typeof options?.activeStep === 'number' &&
    Number.isInteger(options.activeStep) &&
    options.activeStep >= 0 &&
    options.activeStep < ast.steps.length
      ? options.activeStep
      : null;
  const activeStepInfo =
    activeStepIdx !== null ? ast.steps[activeStepIdx] : null;
  const highlightedIds =
    activeStepInfo && activeStepInfo.nodeIds.length > 0
      ? new Set(activeStepInfo.nodeIds)
      : null;

  const edgeColor = dark ? '#64748b' : '#94a3b8';
  const activeEdgeColor = dark ? '#38bdf8' : '#2563eb';
  const bgColor = dark ? '#0f172a' : '#ffffff';
  const labelBg = dark ? '#1e293b' : '#ffffff';
  const labelFg = dark ? '#cbd5e1' : '#475569';

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${totalHeight}" width="${totalWidth}" height="${totalHeight}" role="img" aria-label="Interactive flowchart diagram">`,
    `<defs>`,
    `<marker id="exp-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="${edgeColor}"/></marker>`,
    `<marker id="exp-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="${activeEdgeColor}"/></marker>`,
    `</defs>`,
    `<rect x="0" y="0" width="${totalWidth}" height="${totalHeight}" rx="10" fill="${bgColor}"/>`,
  ];

  // Edges
  for (const edge of ast.edges) {
    const fromBox = boxById.get(edge.from);
    const toBox = boxById.get(edge.to);
    if (!fromBox || !toBox) continue;

    const isHighlighted =
      highlightedIds !== null &&
      (highlightedIds.has(edge.from) || highlightedIds.has(edge.to));
    const opacity = highlightedIds === null || isHighlighted ? '1' : '0.65';
    const stroke = isHighlighted ? activeEdgeColor : edgeColor;
    const marker = isHighlighted ? 'url(#exp-arrow-active)' : 'url(#exp-arrow)';
    const strokeWidth =
      edge.style === 'thick' ? '2.5' : isHighlighted ? '2' : '1.5';
    const dashAttr = edge.style === 'dashed' ? ' stroke-dasharray="5 4"' : '';

    let x1 = fromBox.cx;
    let y1 = fromBox.cy;
    let x2 = toBox.cx;
    let y2 = toBox.cy;

    if (horizontal) {
      if (toBox.cx >= fromBox.cx) {
        x1 = fromBox.x + fromBox.w;
        x2 = toBox.x;
      } else {
        x1 = fromBox.x;
        x2 = toBox.x + toBox.w;
      }
    } else if (toBox.cy >= fromBox.cy) {
      y1 = fromBox.y + fromBox.h;
      y2 = toBox.y;
    } else {
      y1 = fromBox.y;
      y2 = toBox.y + toBox.h;
    }

    const midX = Math.round((x1 + x2) / 2);
    const midY = Math.round((y1 + y2) / 2);
    const pathD = horizontal
      ? `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;

    parts.push(
      `<g opacity="${opacity}"><path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dashAttr} marker-end="${marker}"/>`
    );
    if (edge.label) {
      const clipped =
        edge.label.length > 22 ? `${edge.label.slice(0, 21)}…` : edge.label;
      const badgeW = Math.max(36, clipped.length * 6.5 + 12);
      parts.push(
        `<rect x="${Math.round(midX - badgeW / 2)}" y="${Math.round(midY - 10)}" width="${Math.round(badgeW)}" height="20" rx="6" fill="${labelBg}" stroke="${stroke}" stroke-width="0.75"/>`,
        `<text x="${midX}" y="${midY + 4}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" font-weight="500" fill="${labelFg}">${escapeXmlText(clipped)}</text>`
      );
    }
    parts.push(`</g>`);
  }

  // Nodes
  for (const node of ast.nodes) {
    const box = boxById.get(node.id);
    if (!box) continue;
    const tone = resolveNodeTone(node, options?.nodeStatuses);
    const colors = palette[tone];
    const isHighlighted =
      highlightedIds !== null && highlightedIds.has(node.id);
    const opacity = highlightedIds === null || isHighlighted ? '1' : '0.78';
    const stroke = isHighlighted ? activeEdgeColor : colors.stroke;
    const strokeWidth = isHighlighted ? '2.5' : '1.5';
    const rx =
      node.shape === 'pill' ? '26' : node.shape === 'round' ? '14' : '8';
    const clippedLabel =
      node.label.length > 20 ? `${node.label.slice(0, 19)}…` : node.label;

    parts.push(
      `<g data-node-id="${escapeXmlAttr(node.id)}" opacity="${opacity}">`
    );
    if (node.shape === 'diamond') {
      const pts = `${box.cx},${box.y} ${box.x + box.w},${box.cy} ${box.cx},${box.y + box.h} ${box.x},${box.cy}`;
      parts.push(
        `<polygon points="${pts}" fill="${colors.fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`
      );
    } else {
      parts.push(
        `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="${rx}" fill="${colors.fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`
      );
    }
    parts.push(
      `<text x="${box.cx}" y="${box.cy + 4}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="${colors.text}">${escapeXmlText(clippedLabel)}</text>`,
      `</g>`
    );
  }

  parts.push(`</svg>`);
  const svg = parts.join('');
  const safe = svgToSafeDataUrl(svg);
  if (!safe.ok) return safe;

  return {
    activeStepInfo,
    ast,
    ok: true,
    svg: safe.svg,
    url: safe.url,
  };
};
