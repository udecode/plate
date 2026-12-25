'use client';

import { createView, valueGet } from 'platejs';

import {
  cameraFor,
  type ProbeEditor,
  type ProbeTx,
} from './board-probe-geometry';
import { createProductionRenderer } from './board-production';
import { createBoardRenderer, transformOf } from './board-renderer';
import {
  BROWSER_COHORTS,
  NEXT_RENDER_ARM,
  parseBoardQuery,
} from './browser-cohorts';
import {
  type BoardFault,
  buildBoardFixture,
  buildFlatFixture,
  expectedReadback,
  readBoardWorkload,
  shiftBoardFixture,
  type StoredValue,
  toShippedStorage,
  toStubLayout,
} from './stub-board';

const STUB_FAULTS = new Set<string>(['N', 'A', 'S', 'F', 'position']);

export const prepareBoardScale = (search: string) => {
  const query = parseBoardQuery(search);
  const claim = BROWSER_COHORTS[query.cohort];
  const fault =
    query.knownBad && STUB_FAULTS.has(query.knownBad)
      ? (query.knownBad as BoardFault)
      : undefined;
  const claimed = buildBoardFixture(claim.workload);
  const claimedCamera = cameraFor(claim.view, claimed);
  const claimedRead = readBoardWorkload(
    claimed.value,
    claimed.typed.shapeId,
    [],
    claimedCamera,
    false
  );
  const faulted = fault ? buildBoardFixture(claim.workload, fault) : claimed;
  const view =
    query.knownBad === 'view' && claim.view === 'dense' ? 'typed' : claim.view;
  const stub = query.renderer === 'stub';
  const wanted = cameraFor(view, faulted);
  const offset = stub ? { x: 0, y: 0 } : { x: wanted.x, y: wanted.y };
  const shifted = stub ? faulted : shiftBoardFixture(faulted, offset);
  const camera = cameraFor(view, shifted, offset);
  const built = stub ? shifted : toShippedStorage(shifted);
  const mountedArm =
    query.knownBad === 'arm' ? NEXT_RENDER_ARM[query.arm] : query.arm;
  const flat =
    query.build === 'flat' ? buildFlatFixture(claimedRead.blockCount) : null;
  const rendererConfig = { arm: mountedArm, camera, plant: query.plant };
  const renderer = stub
    ? createBoardRenderer(rendererConfig)
    : createProductionRenderer(rendererConfig);

  return {
    camera,
    claim,
    claimed: {
      blocks: claimedRead.blockCount,
      board: {
        ...expectedReadback(claim.workload),
        shapesInView: claimedRead.shapesInView,
      },
      cohort: query.cohort,
    },
    fixture: built,
    mountedArm,
    offset,
    plugins: renderer.plugins,
    query,
    renderer,
    textPath: flat ? flat.textPath : built.typed.textPath,
    typedShapeId: flat ? null : built.typed.shapeId,
    value: flat ? flat.value : built.value,
  };
};

export type PreparedBoardScale = ReturnType<typeof prepareBoardScale>;

export const createProbeContext = (
  editor: ProbeEditor,
  prepared: PreparedBoardScale
) => {
  const { query, renderer, textPath } = prepared;
  const typedRoot = prepared.typedShapeId ? prepared.fixture.typed.root : null;
  const typedView = () => (typedRoot ? renderer.viewOf(typedRoot) : null);
  const readCamera = () => typedView()?.camera ?? prepared.camera;
  const boardLayer = () => typedView()?.layer ?? null;
  const readBoardTransform = () => transformOf(typedView());
  const rootUpdate = (run: (tx: ProbeTx) => void) =>
    (
      createView(editor, {
        root: typedRoot ?? '',
      }) as unknown as {
        update: (run: (tx: ProbeTx) => void) => void;
      }
    ).update(run);
  const storedValue = () =>
    toStubLayout(JSON.parse(JSON.stringify(valueGet(editor))) as StoredValue);
  const storedBoard = () => storedValue().roots?.[typedRoot ?? ''] ?? null;
  const rootShapes = () =>
    (valueGet(editor) as StoredValue).roots?.[typedRoot ?? ''] ?? [];
  const boardHost = () =>
    document.querySelector<HTMLElement>(`[data-board="${typedRoot}"]`);
  const surfaceRect = () =>
    boardLayer()?.parentElement?.getBoundingClientRect() ?? null;
  const textHost = () => {
    const view = typedRoot ? createView(editor, { root: typedRoot }) : editor;
    const nodeKey = (
      view as unknown as { key: (p: readonly number[]) => string | null }
    ).key(textPath);
    const scope = typedRoot
      ? document.querySelector(`[data-board="${typedRoot}"]`)
      : document;

    if (!scope || !nodeKey) return null;

    const candidates = Array.from(
      scope.querySelectorAll<HTMLElement>(
        `[data-editor-node="text"][data-editor-node-key="${nodeKey}"]`
      )
    );

    return (
      candidates.find((el) => typedRoot || !el.closest('[data-board]')) ?? null
    );
  };
  const editable = () =>
    textHost()?.closest<HTMLElement>('[contenteditable="true"]') ??
    document.querySelector<HTMLElement>('[contenteditable="true"]');
  const typedText = () =>
    textHost()?.textContent?.replaceAll('\uFEFF', '') ?? null;
  const shapeElements = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-shape-id]'));
  const shapeElement = (id: string) =>
    boardHost()?.querySelector<HTMLElement>(`[data-board-shape="${id}"]`) ??
    null;
  const arrowPathOf = (id: string) =>
    shapeElement(id)?.querySelector('svg path')?.getAttribute('d') ?? null;
  const isMounted = (shapeId: string) =>
    document.querySelector(`[data-shape-id="${shapeId}"]`) !== null;

  return {
    arrowPathOf,
    boardHost,
    boardLayer,
    boardStats: renderer.stats,
    editable,
    editor,
    isMounted,
    plant: query.plant,
    plantWork: renderer.plantWork,
    prepared,
    query,
    readBoardTransform,
    readCamera,
    renderer,
    rootShapes,
    rootUpdate,
    shapeElement,
    shapeElements,
    storedBoard,
    storedValue,
    surfaceRect,
    textHost,
    textPath,
    typedRoot,
    typedText,
    typedView,
  };
};

export type ProbeContext = ReturnType<typeof createProbeContext>;
