import {
  type ExplainerStatusTone,
  parseMermaidFlowchart,
  resolveNodeTone,
  type MermaidFlowDirection,
  type MermaidFlowNode,
  STATUS_CLASS_DEFS,
  type MermaidFlowEdge,
  serializeMermaidFlowchart,
} from './mermaid';

// Deterministic FNV-1a 32-bit hash for idempotent Board shape IDs
const fnv1aHex = (input: string): string => {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

/** Canonical derive board explainer shape id constant defined for the live explainer diagram, SVG, and binding engine. */
export const deriveBoardExplainerShapeId = (
  boardId: string,
  kind: 'arrow' | 'node',
  key: string
): string => `exp_${kind}_${fnv1aHex(`${boardId}:${kind}:${key}`)}`;

/** Structured payload carrying `endShapeId`, `height`, `kind`, `label`, `shapeId`, and more for the live explainer diagram, SVG, and binding engine. */
export type ExplainerBoardShapeLike = Readonly<{
  endShapeId?: string;
  height?: number;
  kind: 'arrow' | 'geo';
  label: string;
  shapeId: string;
  startShapeId?: string;
  tone?: ExplainerStatusTone;
  width?: number;
  x: number;
  y: number;
}>;

/** Structured payload carrying `arrows`, `mapping`, `nodes` for the live explainer diagram, SVG, and binding engine. */
export type ExplainerBoardSyncPlan = Readonly<{
  arrows: ReadonlyArray<
    Readonly<{
      endShapeId: string;
      fromNodeId: string;
      label?: string;
      shapeId: string;
      startShapeId: string;
      toNodeId: string;
    }>
  >;
  mapping: Readonly<Record<string, string>>;
  nodes: ReadonlyArray<
    Readonly<{
      height: number;
      label: string;
      mermaidId: string;
      preservedPosition: boolean;
      shapeId: string;
      tone: ExplainerStatusTone;
      width: number;
      x: number;
      y: number;
    }>
  >;
}>;

/**
 * Compute an idempotent Mermaid flowchart -> Plate Board sync plan.
 * Derives deterministic shape IDs from `(boardId, mermaidId)` and preserves
 * existing user-moved positions/sizes while updating labels and status tones.
 */
export const syncMermaidToBoardGraph = (
  source: string,
  existingShapes: readonly ExplainerBoardShapeLike[],
  options: Readonly<{
    boardId: string;
    existingMapping?: Readonly<Record<string, string>>;
    nodeStatuses?: Readonly<Record<string, unknown>>;
  }>
): ExplainerBoardSyncPlan | null => {
  const ast = parseMermaidFlowchart(source);
  if (!ast) return null;

  const existingById = new Map<string, ExplainerBoardShapeLike>();
  for (const shape of existingShapes) {
    existingById.set(shape.shapeId, shape);
  }

  const mapping: Record<string, string> = Object.create(null);
  const horizontal = ast.direction === 'LR' || ast.direction === 'RL';

  const nodes = ast.nodes.map((node, index) => {
    const mappedId =
      options.existingMapping && Object.hasOwn(options.existingMapping, node.id)
        ? options.existingMapping[node.id]
        : undefined;
    const shapeId =
      mappedId && existingById.has(mappedId)
        ? mappedId
        : deriveBoardExplainerShapeId(options.boardId, 'node', node.id);
    mapping[node.id] = shapeId;

    const existing = existingById.get(shapeId);
    const defaultX = horizontal ? 80 + index * 220 : 120 + (index % 3) * 220;
    const defaultY = horizontal
      ? 120 + (index % 2) * 120
      : 80 + Math.floor(index / 3) * 130;

    return {
      height: existing?.height ?? 68,
      label: node.label,
      mermaidId: node.id,
      preservedPosition: existing !== undefined,
      shapeId,
      tone: resolveNodeTone(node, options.nodeStatuses),
      width: existing?.width ?? 168,
      x: existing?.x ?? defaultX,
      y: existing?.y ?? defaultY,
    };
  });

  const arrows = ast.edges
    .filter(
      (edge) =>
        Object.hasOwn(mapping, edge.from) && Object.hasOwn(mapping, edge.to)
    )
    .map((edge, idx) => ({
      endShapeId: mapping[edge.to],
      fromNodeId: edge.from,
      ...(edge.label ? { label: edge.label } : {}),
      shapeId: deriveBoardExplainerShapeId(
        options.boardId,
        'arrow',
        `${edge.from}->${edge.to}:${idx}`
      ),
      startShapeId: mapping[edge.from],
      toNodeId: edge.to,
    }));

  return { arrows, mapping, nodes };
};

/**
 * Project Plate Board geo shapes and bound arrows back into deterministic
 * Mermaid flowchart source, preserving existing `%% step:` walkthrough captions
 * and Mermaid node IDs when a mapping or base source is provided.
 */
export const syncBoardGraphToMermaid = (
  shapes: readonly ExplainerBoardShapeLike[],
  options?: Readonly<{
    baseSource?: string;
    direction?: MermaidFlowDirection;
    mapping?: Readonly<Record<string, string>>;
  }>
): string => {
  const baseAst = options?.baseSource
    ? parseMermaidFlowchart(options.baseSource)
    : null;
  const direction = options?.direction ?? baseAst?.direction ?? 'LR';

  const reverseMap = new Map<string, string>();
  if (options?.mapping) {
    for (const [mermaidId, shapeId] of Object.entries(options.mapping)) {
      reverseMap.set(shapeId, mermaidId);
    }
  }

  const geoShapes = shapes.filter((s) => s.kind === 'geo');
  const arrowShapes = shapes.filter((s) => s.kind === 'arrow');

  const idByShapeId = new Map<string, string>();
  const usedIds = new Set<string>();
  const nodes: MermaidFlowNode[] = [];
  const classDefs: Record<string, string> = baseAst
    ? { ...baseAst.classDefs }
    : Object.create(null);

  for (let i = 0; i < geoShapes.length; i += 1) {
    const shape = geoShapes[i];
    const mapped = reverseMap.get(shape.shapeId);
    let candidate =
      mapped && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(mapped) ? mapped : `N${i + 1}`;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${mapped ?? `N${i + 1}`}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidate);
    idByShapeId.set(shape.shapeId, candidate);

    const tone = shape.tone ?? 'default';
    let className: string | undefined;
    if (tone !== 'default') {
      className = `status_${tone}`;
      classDefs[className] = STATUS_CLASS_DEFS[tone];
    }

    nodes.push({
      ...(className ? { className } : {}),
      id: candidate,
      label: shape.label.trim() || candidate,
      shape: 'rect',
    });
  }

  const edges: MermaidFlowEdge[] = [];
  for (const arrow of arrowShapes) {
    if (!arrow.startShapeId || !arrow.endShapeId) continue;
    const from = idByShapeId.get(arrow.startShapeId);
    const to = idByShapeId.get(arrow.endShapeId);
    if (!from || !to) continue;
    edges.push({
      from,
      ...(arrow.label.trim() ? { label: arrow.label.trim() } : {}),
      style: 'solid',
      to,
    });
  }

  return serializeMermaidFlowchart({
    classDefs,
    direction,
    edges,
    nodes,
    steps: baseAst?.steps ?? [],
  });
};
