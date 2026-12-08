import {
  createEditor,
  definePlugin,
  defineStateField,
  type Element,
  property,
  schema,
} from '../src';
import {
  createGridWindowMap,
  type GridCellSpan,
} from '../src/core/grid-window-map';
import {
  DEFAULT_PAGE_SETTINGS,
  definePageSettingsIndex,
  type PageSectionOverride,
  type PageSectionSettings,
  type PageSettings,
  paginationPageField,
} from '../src/pagination/index';
import { samePageSettings } from '../src/pagination/page-slicer.internal';
import {
  resolveEffectiveRole,
  resolveVirtualizedFlowItemRole,
} from '../src/react/editable/aria-roles';
import {
  buildGridCellDOMProps,
  buildGridColSpacerDOMProps,
  buildGridContainerDOMProps,
  buildGridRowDOMProps,
  buildGridRowSpacerDOMProps,
} from '../src/react/virtualized/grid-window-helpers.internal';
import {
  createBlockViewportJumpController,
  createGridViewportJumpController,
  type GridViewportJumpEvent,
  type ViewportJumpTimerScheduler,
  type VirtualizedViewportJumpEvent,
} from '../src/react/virtualized/viewport-a11y.internal';
import { createSimRng } from '../src/testing/core';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = new Set(process.argv.slice(2));
const isLight = args.has('--light');
const seedArg = process.argv.slice(2).find((arg) => arg.startsWith('--seed='));
const BASE_SEED = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10) || 20_261_208
  : 20_261_208;

const assert = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new Error(`[virtualized-a11y-chrome-invariants] ${message}`);
  }
};

type FakeTimerEntry = {
  callback: () => void;
  dueAt: number;
  id: number;
};

const createFakeScheduler = (delayMs = 150) => {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, FakeTimerEntry>();

  const scheduler: ViewportJumpTimerScheduler = {
    clear: (handle) => {
      timers.delete(handle as number);
    },
    delayMs,
    schedule: (callback, delay) => {
      const id = nextId;
      nextId += 1;

      timers.set(id, { callback, dueAt: now + delay, id });

      return id;
    },
  };

  return {
    advance: (ms: number) => {
      now += ms;
      while (true) {
        let ready: FakeTimerEntry | null = null;

        for (const entry of timers.values()) {
          if (entry.dueAt <= now && (!ready || entry.dueAt < ready.dueAt)) {
            ready = entry;
          }
        }
        if (!ready) break;
        timers.delete(ready.id);
        ready.callback();
      }
    },
    pendingCount: () => timers.size,
    scheduler,
  };
};

// Check 1: W3C ARIA 1.3 2D Grid & Span-Origin Oracle (including 50k x 50 scale)

const findReferenceSpan = (
  spans: readonly GridCellSpan[],
  row: number,
  col: number
): GridCellSpan | null => {
  for (const span of spans) {
    if (
      row >= span.row &&
      row < span.row + span.rowSpan &&
      col >= span.col &&
      col < span.col + span.colSpan
    ) {
      return span;
    }
  }

  return null;
};

const verifyGridAriaContract = (
  rowCount: number,
  colCount: number,
  spans: readonly GridCellSpan[],
  pinnedRows: number,
  pinnedCols: number,
  probes: ReadonlyArray<Readonly<{ col: number; row: number }>>
) => {
  const map = createGridWindowMap({
    colCount,
    defaultColWidth: 120,
    defaultRowHeight: 36,
    pinnedCols,
    pinnedRows,
    rowCount,
    spans,
  });

  const gridProps = buildGridContainerDOMProps(map.rowCount, map.colCount);

  assert(
    gridProps['aria-rowcount'] === rowCount,
    `aria-rowcount mismatch: expected ${rowCount}, got ${gridProps['aria-rowcount']}`
  );
  assert(
    gridProps['aria-colcount'] === colCount,
    `aria-colcount mismatch: expected ${colCount}, got ${gridProps['aria-colcount']}`
  );
  assert(
    gridProps['data-editor-grid-virtualized'] === 'true',
    'missing data-editor-grid-virtualized'
  );

  const noop = () => {};
  const composingRef = { current: false };

  for (const { col, row } of probes) {
    const validRow = Number.isInteger(row) && row >= 0 && row < rowCount;
    const validCol = Number.isInteger(col) && col >= 0 && col < colCount;
    const rowProps = buildGridRowDOMProps(row, map.rowCount);

    if (validRow) {
      assert(
        rowProps['aria-rowindex'] === row + 1 &&
          rowProps['aria-rowindex'] >= 1 &&
          rowProps['aria-rowindex'] <= rowCount,
        `row ${row}: invalid aria-rowindex ${rowProps['aria-rowindex']}`
      );
    } else {
      assert(
        rowProps['aria-rowindex'] === undefined,
        `out-of-bounds row ${row} must omit aria-rowindex`
      );
    }

    const cellProps = buildGridCellDOMProps({
      activeCell: null,
      blurredWhileComposingRef: composingRef,
      col,
      composingCell: null,
      isInsideEditableRuntime: true,
      map,
      row,
      setActiveCell: noop,
      setComposingCell: noop,
    });

    if (!validRow || !validCol) {
      assert(
        cellProps['aria-rowindex'] === undefined &&
          cellProps['aria-colindex'] === undefined &&
          cellProps['aria-rowspan'] === undefined &&
          cellProps['aria-colspan'] === undefined,
        `out-of-bounds cell (${row}, ${col}) must omit ARIA indices`
      );
      continue;
    }

    const refSpan = findReferenceSpan(spans, row, col);
    const expectedRowIndex = (refSpan ? refSpan.row : row) + 1;
    const expectedColIndex = (refSpan ? refSpan.col : col) + 1;
    const expectedRowSpan =
      refSpan && refSpan.rowSpan > 1 ? refSpan.rowSpan : undefined;
    const expectedColSpan =
      refSpan && refSpan.colSpan > 1 ? refSpan.colSpan : undefined;

    assert(
      cellProps['aria-rowindex'] === expectedRowIndex,
      `cell (${row},${col}) aria-rowindex expected ${expectedRowIndex}, got ${cellProps['aria-rowindex']}`
    );
    assert(
      cellProps['aria-colindex'] === expectedColIndex,
      `cell (${row},${col}) aria-colindex expected ${expectedColIndex}, got ${cellProps['aria-colindex']}`
    );
    assert(
      cellProps['aria-rowspan'] === expectedRowSpan,
      `cell (${row},${col}) aria-rowspan expected ${expectedRowSpan}, got ${cellProps['aria-rowspan']}`
    );
    assert(
      cellProps['aria-colspan'] === expectedColSpan,
      `cell (${row},${col}) aria-colspan expected ${expectedColSpan}, got ${cellProps['aria-colspan']}`
    );
  }

  const rowSpacer = buildGridRowSpacerDOMProps('grid:test', {
    end: 100,
    offset: 36,
    size: 3600,
    start: 1,
  });
  const colSpacer = buildGridColSpacerDOMProps('grid:test', {
    end: 20,
    offset: 120,
    size: 2400,
    start: 1,
  });

  assert(Boolean(rowSpacer['aria-hidden']), 'row spacer must be aria-hidden');
  assert(Boolean(colSpacer['aria-hidden']), 'col spacer must be aria-hidden');
};

const runGridAriaInvariants = () => {
  const rng = createSimRng(BASE_SEED ^ 0x11_11_22_22);

  // 1. Clipped span crossing window boundary (row 25..34, mounted rows include 31, 32)
  verifyGridAriaContract(
    50_000,
    50,
    [
      { col: 1, colSpan: 3, row: 25, rowSpan: 10 },
      { col: 40, colSpan: 2, row: 49_990, rowSpan: 5 },
    ],
    1,
    1,
    [
      { col: 0, row: 0 },
      { col: 1, row: 25 },
      { col: 1, row: 31 },
      { col: 2, row: 32 },
      { col: 3, row: 34 },
      { col: 41, row: 49_994 },
      { col: 49, row: 49_999 },
      { col: -1, row: 0 },
      { col: 0, row: -1 },
      { col: 50, row: 0 },
      { col: 0, row: 50_000 },
      { col: 1.5, row: 2 },
    ]
  );

  // 2. Empty axes
  verifyGridAriaContract(0, 0, [], 0, 0, [{ col: 0, row: 0 }]);
  verifyGridAriaContract(0, 5, [], 0, 0, [{ col: 0, row: 0 }]);
  verifyGridAriaContract(5, 0, [], 0, 0, [{ col: 0, row: 0 }]);

  // 3. Randomized grids with disjoint spans
  const trials = isLight ? 12 : 40;
  let checkedSpanCovered = 0;

  for (let t = 0; t < trials; t += 1) {
    const rowCount = 20 + Math.floor(rng.next() * 200);
    const colCount = 5 + Math.floor(rng.next() * 25);
    const spans: GridCellSpan[] = [];
    const occupied = new Set<string>();

    for (let s = 0; s < 12; s += 1) {
      const r = Math.floor(rng.next() * rowCount);
      const c = Math.floor(rng.next() * colCount);
      const rs = Math.min(rowCount - r, 1 + Math.floor(rng.next() * 4));
      const cs = Math.min(colCount - c, 1 + Math.floor(rng.next() * 3));

      if (rs === 1 && cs === 1) continue;
      let overlaps = false;

      for (let rr = r; rr < r + rs && !overlaps; rr += 1) {
        for (let cc = c; cc < c + cs; cc += 1) {
          if (occupied.has(`${rr}:${cc}`)) {
            overlaps = true;
            break;
          }
        }
      }
      if (overlaps) continue;
      for (let rr = r; rr < r + rs; rr += 1) {
        for (let cc = c; cc < c + cs; cc += 1) {
          occupied.add(`${rr}:${cc}`);
        }
      }
      spans.push({ col: c, colSpan: cs, row: r, rowSpan: rs });
    }

    const probes: Array<{ col: number; row: number }> = [];

    for (const span of spans) {
      probes.push({ col: span.col, row: span.row });
      probes.push({
        col: span.col + span.colSpan - 1,
        row: span.row + span.rowSpan - 1,
      });
      checkedSpanCovered += 1;
    }
    for (let p = 0; p < 15; p += 1) {
      probes.push({
        col: Math.floor(rng.next() * (colCount + 2)) - 1,
        row: Math.floor(rng.next() * (rowCount + 2)) - 1,
      });
    }

    verifyGridAriaContract(rowCount, colCount, spans, 1, 1, probes);
  }

  assertReached('grid-aria-span-covered', checkedSpanCovered > 0);
};

// Check 2: W3C ARIA 1.3 Block-Flow Role Matrix Oracle

const runRoleMatrixInvariants = () => {
  const cases: ReadonlyArray<
    Readonly<{
      expectedEffective: string | null;
      expectedItem: 'article' | 'listitem' | null;
      input: string | undefined;
    }>
  > = [
    { expectedEffective: 'textbox', expectedItem: null, input: undefined },
    { expectedEffective: 'textbox', expectedItem: null, input: 'textbox' },
    { expectedEffective: 'feed', expectedItem: 'article', input: 'feed' },
    {
      expectedEffective: 'feed',
      expectedItem: 'article',
      input: 'unknown FEED',
    },
    { expectedEffective: 'list', expectedItem: 'listitem', input: 'list' },
    {
      expectedEffective: 'list',
      expectedItem: 'listitem',
      input: 'custom list',
    },
    { expectedEffective: 'grid', expectedItem: null, input: 'grid' },
    { expectedEffective: 'table', expectedItem: null, input: 'table' },
    { expectedEffective: 'treegrid', expectedItem: null, input: 'treegrid' },
    { expectedEffective: 'listbox', expectedItem: null, input: 'listbox' },
    { expectedEffective: 'tree', expectedItem: null, input: 'tree' },
    { expectedEffective: 'menu', expectedItem: null, input: 'menu' },
    { expectedEffective: 'menubar', expectedItem: null, input: 'menubar' },
    { expectedEffective: 'tablist', expectedItem: null, input: 'tablist' },
    {
      expectedEffective: 'radiogroup',
      expectedItem: null,
      input: 'radiogroup',
    },
    { expectedEffective: 'generic', expectedItem: null, input: 'generic' },
    { expectedEffective: 'document', expectedItem: null, input: 'document' },
    { expectedEffective: null, expectedItem: null, input: 'nonexistent-role' },
  ];

  for (const c of cases) {
    const eff = resolveEffectiveRole(c.input);
    const item = resolveVirtualizedFlowItemRole(eff);

    assert(
      eff === c.expectedEffective,
      `resolveEffectiveRole(${String(c.input)}) expected ${String(c.expectedEffective)}, got ${String(eff)}`
    );
    assert(
      item === c.expectedItem,
      `resolveVirtualizedFlowItemRole(${String(eff)}) expected ${String(c.expectedItem)}, got ${String(item)}`
    );
  }

  assertReached('aria-role-matrix-checked', cases.length === 18);
};

// Check 3: Viewport-Jump Coalescing & Anti-Spam State-Machine Oracle (1D & 2D)

const runJumpCoalescerInvariants = () => {
  const fake = createFakeScheduler(150);
  const events1D: VirtualizedViewportJumpEvent[] = [];
  const ctrl1D = createBlockViewportJumpController(fake.scheduler);
  const formatter1D = (e: VirtualizedViewportJumpEvent) => {
    events1D.push(e);

    return `Blocks ${e.startIndex + 1}-${e.endIndex + 1} of ${e.totalCount}`;
  };

  // Baseline mount must stay silent.
  ctrl1D.recordRange(
    { endIndex: 20, startIndex: 0, totalCount: 50_000 },
    { enabled: true, formatter: formatter1D }
  );
  fake.advance(500);
  assert(events1D.length === 0, 'initial mount must not announce');

  // Overlapping continuous scroll steps must stay silent.
  for (let start = 3; start <= 60; start += 3) {
    ctrl1D.recordRange(
      { endIndex: start + 20, startIndex: start, totalCount: 50_000 },
      { enabled: true, formatter: formatter1D }
    );
  }
  fake.advance(500);
  assert(
    events1D.length === 0,
    'continuous overlapping scroll must not announce'
  );

  // Adjacent 1-block materialization (arrowing across edge) must stay silent.
  ctrl1D.noteExplicitJump(81);
  ctrl1D.recordRange(
    { endIndex: 81, startIndex: 61, totalCount: 50_000 },
    { enabled: true, formatter: formatter1D }
  );
  fake.advance(500);
  assert(events1D.length === 0, 'adjacent 1-block reveal must not announce');

  // Rapid multi-hop discontinuous jump coalesces into ONE settled announcement.
  ctrl1D.recordRange(
    { endIndex: 520, startIndex: 500, totalCount: 50_000 },
    { enabled: true, formatter: formatter1D }
  );
  fake.advance(50);
  ctrl1D.recordRange(
    { endIndex: 4220, startIndex: 4200, totalCount: 50_000 },
    { enabled: true, formatter: formatter1D }
  );
  fake.advance(100);
  assert(events1D.length === 0, 'must wait for trailing-edge settle');
  fake.advance(60);
  assert(events1D.length === 1, 'must emit one coalesced scroll jump');
  assert(
    events1D[0].previousStartIndex === 61 &&
      events1D[0].previousEndIndex === 81 &&
      events1D[0].startIndex === 4200 &&
      events1D[0].endIndex === 4220 &&
      events1D[0].reason === 'scroll',
    `unexpected coalesced 1D event: ${JSON.stringify(events1D[0])}`
  );

  // Drag out and back within coalesce window cancels pending speech.
  ctrl1D.recordRange(
    { endIndex: 10_020, startIndex: 10_000, totalCount: 50_000 },
    { enabled: true, formatter: formatter1D }
  );
  fake.advance(50);
  ctrl1D.recordRange(
    { endIndex: 4225, startIndex: 4205, totalCount: 50_000 },
    { enabled: true, formatter: formatter1D }
  );
  fake.advance(300);
  assert(
    events1D.length === 1 && fake.pendingCount() === 0,
    'returning to origin before settle must cancel pending announcement'
  );

  // Explicit programmatic jump consumes target once.
  ctrl1D.noteExplicitJump(25_000);
  ctrl1D.recordRange(
    { endIndex: 25_010, startIndex: 24_990, totalCount: 50_000 },
    { enabled: true, formatter: formatter1D }
  );
  fake.advance(200);
  assert(
    events1D.length === 2 &&
      events1D[1].reason === 'jump' &&
      events1D[1].targetIndex === 25_000,
    `expected explicit jump event, got ${JSON.stringify(events1D[1])}`
  );

  // Print / disable / dispose cancels pending timers and stays silent.
  ctrl1D.recordRange(
    { endIndex: 40_020, startIndex: 40_000, totalCount: 50_000 },
    { enabled: true, formatter: formatter1D }
  );
  ctrl1D.recordRange(
    { endIndex: 49_999, startIndex: 0, totalCount: 50_000 },
    { enabled: false, formatter: formatter1D }
  );
  fake.advance(500);
  assert(
    events1D.length === 2 && fake.pendingCount() === 0,
    'printing/disable must cancel pending announcement'
  );
  ctrl1D.dispose();

  // 2D Grid controller: all-pinned grid stays silent; horizontal-only jump announces.
  const events2D: GridViewportJumpEvent[] = [];
  const ctrl2D = createGridViewportJumpController(fake.scheduler);
  const formatter2D = (e: GridViewportJumpEvent) => {
    events2D.push(e);

    return `R${e.rowStart + 1}C${e.colStart + 1}`;
  };

  // All rows and cols pinned -> invalid range (end < start) -> silent.
  ctrl2D.recordRange(
    {
      colEnd: -1,
      colStart: 5,
      rowEnd: -1,
      rowStart: 5,
      totalCols: 5,
      totalRows: 5,
    },
    { enabled: true, formatter: formatter2D }
  );
  fake.advance(300);
  assert(events2D.length === 0, 'all-pinned grid must remain silent');

  // Baseline + horizontal discontinuous jump.
  ctrl2D.recordRange(
    {
      colEnd: 5,
      colStart: 1,
      rowEnd: 20,
      rowStart: 1,
      totalCols: 50,
      totalRows: 50_000,
    },
    { enabled: true, formatter: formatter2D }
  );
  ctrl2D.noteExplicitJump({ col: 40, row: 10 });
  ctrl2D.recordRange(
    {
      colEnd: 44,
      colStart: 38,
      rowEnd: 20,
      rowStart: 1,
      totalCols: 50,
      totalRows: 50_000,
    },
    { enabled: true, formatter: formatter2D }
  );
  fake.advance(200);
  assert(
    events2D.length === 1 &&
      events2D[0].reason === 'jump' &&
      events2D[0].targetCell?.col === 40 &&
      events2D[0].colStart === 38,
    `expected horizontal grid jump, got ${JSON.stringify(events2D[0])}`
  );
  ctrl2D.dispose();

  assertReached(
    'jump-coalescer-1d-and-2d',
    events1D.length === 2 && events2D.length === 1
  );
};

// Check 4: #2 definePageSettingsIndex Differential Oracle & 10,000-Block Work-Count Gate

const SectionBreakPlugin = definePlugin('test-section-break', {
  schema: () => ({
    elements: {
      blockquote: {
        content: schema.content.types(['p', 'sectionBreak', 'legacyBreak'], {
          default: { type: 'p' },
          min: 1,
        }),
      },
      legacyBreak: schema.element.textBlock({
        properties: {
          orientation: property.enum(['portrait', 'landscape']),
        },
      }),
      p: schema.element.textBlock(),
      sectionBreak: schema.element.textBlock({
        properties: {
          breakType: property.enum([
            'continuous',
            'evenPage',
            'nextPage',
            'oddPage',
          ]),
          colCount: property.number(),
          margins: property.number(),
          orientation: property.enum(['portrait', 'landscape']),
          preset: property.enum(['a4', 'letter']),
          widthPx: property.number(),
        },
      }),
    },
  }),
  stateFields: [paginationPageField],
});

const BareSchemaPlugin = definePlugin('test-bare-section-break', {
  schema: () => ({
    elements: {
      p: schema.element.textBlock(),
      sectionBreak: schema.element.textBlock({
        properties: {
          orientation: property.enum(['portrait', 'landscape']),
        },
      }),
    },
  }),
});

const extractTestSection = (node: Element): PageSectionOverride => {
  const rec = node as unknown as Record<string, unknown>;
  const colCount = typeof rec.colCount === 'number' ? rec.colCount : undefined;
  const widthPx = typeof rec.widthPx === 'number' ? rec.widthPx : undefined;

  return {
    ...(typeof rec.breakType === 'string'
      ? { breakType: rec.breakType as PageSectionOverride['breakType'] }
      : {}),
    ...(colCount !== undefined ? { columns: { count: colCount } } : {}),
    ...(typeof rec.margins === 'number' ? { margins: rec.margins } : {}),
    ...(rec.orientation === 'portrait' || rec.orientation === 'landscape'
      ? { orientation: rec.orientation }
      : {}),
    ...(rec.preset === 'a4' || rec.preset === 'letter'
      ? { preset: rec.preset }
      : {}),
    ...(widthPx !== undefined ? { size: { heightPx: 1000, widthPx } } : {}),
  };
};

// Independent naive full-tree reference oracle (scans all top-level children).
const referenceProjectPageSettings = (
  children: readonly Element[],
  base: PageSettings
): PageSettings => {
  const breaks: Array<{ index: number; node: Element }> = [];

  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];

    if (node.type === 'sectionBreak' || node.type === 'legacyBreak') {
      breaks.push({ index: i, node });
    }
  }
  if (breaks.length === 0) return base;

  const sections: PageSectionSettings[] = [
    {
      afterBlockIndex: breaks[0].index,
      ...(base.columns !== undefined ? { columns: base.columns } : {}),
      ...(base.differentFirstPage !== undefined
        ? { differentFirstPage: base.differentFirstPage }
        : {}),
      ...(base.footerRoots !== undefined
        ? { footerRoots: base.footerRoots }
        : {}),
      ...(base.headerRoots !== undefined
        ? { headerRoots: base.headerRoots }
        : {}),
      margins: base.margins,
      ...(base.orientation !== undefined
        ? { orientation: base.orientation }
        : {}),
      ...(base.pageNumbering !== undefined
        ? { pageNumbering: base.pageNumbering }
        : {}),
      preset: base.preset,
      ...(base.size !== undefined ? { size: base.size } : {}),
    },
  ];

  for (let i = 0; i < breaks.length; i += 1) {
    const cur = breaks[i];
    const next = breaks[i + 1];
    const ov = extractTestSection(cur.node);

    sections.push({
      ...(next ? { afterBlockIndex: next.index } : {}),
      breakType: ov.breakType ?? 'nextPage',
      ...((ov.columns ?? base.columns)
        ? { columns: ov.columns ?? base.columns }
        : {}),
      ...(ov.differentFirstPage !== undefined
        ? { differentFirstPage: ov.differentFirstPage }
        : base.differentFirstPage !== undefined
          ? { differentFirstPage: base.differentFirstPage }
          : {}),
      ...((ov.footerRoots ?? base.footerRoots)
        ? { footerRoots: ov.footerRoots ?? base.footerRoots }
        : {}),
      ...((ov.headerRoots ?? base.headerRoots)
        ? { headerRoots: ov.headerRoots ?? base.headerRoots }
        : {}),
      margins: ov.margins ?? base.margins,
      ...((ov.orientation ?? base.orientation)
        ? { orientation: ov.orientation ?? base.orientation }
        : {}),
      ...((ov.pageNumbering ?? base.pageNumbering)
        ? { pageNumbering: ov.pageNumbering ?? base.pageNumbering }
        : {}),
      preset: ov.preset ?? base.preset,
      ...((ov.size ?? base.size) ? { size: ov.size ?? base.size } : {}),
    });
  }

  return { ...base, sections };
};

const runPageSettingsIndexInvariants = () => {
  // 1. Bare Plite editor without paginationPageField installed falls back cleanly to defaultSettings.
  const bareEditor = createEditor({
    initialValue: [
      { children: [{ text: 'hello' }], type: 'p' },
      {
        children: [{ text: '' }],
        orientation: 'landscape',
        type: 'sectionBreak',
      },
    ],
    plugins: [BareSchemaPlugin],
  });
  const bareIdx = definePageSettingsIndex('bare-page-settings', {
    defaultSettings: { margins: 64, preset: 'a4' },
    extractSection: ({ node }) => extractTestSection(node),
    sectionBreakTypes: 'sectionBreak',
  });
  const bareResult = bareEditor.read.index(bareIdx);

  assert(
    bareResult.preset === 'a4' &&
      bareResult.margins === 64 &&
      bareResult.sections?.length === 2 &&
      bareResult.sections[0].afterBlockIndex === 1 &&
      bareResult.sections[1].orientation === 'landscape',
    `bare Plite fallback failed: ${JSON.stringify(bareResult)}`
  );

  // 2. Explicit uninstalled custom baseField MUST throw.
  const customUninstalledField = defineStateField<PageSettings | null>({
    initial: () => null,
    key: 'custom.uninstalled.page',
  });
  const strictIdx = definePageSettingsIndex('strict-page-settings', {
    baseField: customUninstalledField,
    sectionBreakTypes: 'sectionBreak',
  });
  let threwOnUninstalled = false;

  try {
    bareEditor.read.index(strictIdx);
  } catch {
    threwOnUninstalled = true;
  }
  assert(
    threwOnUninstalled,
    'explicitly passed uninstalled baseField must throw'
  );

  // 3. Differential oracle across multi-type breaks, columns/size inheritance, nested-only breaks,
  //    edge breaks (index 0, final block), deleting final break (preserving imported base.sections),
  //    and exact evaluation / Salsa early-cutoff counts.
  let extractCalls = 0;
  const multiTypeIdx = definePageSettingsIndex('multi-type-page-settings', {
    extractSection: ({ node }) => {
      extractCalls += 1;

      return extractTestSection(node);
    },
    sectionBreakTypes: ['sectionBreak', 'legacyBreak'],
  });

  const editor = createEditor({
    initialValue: [
      {
        children: [{ text: '' }],
        orientation: 'landscape',
        type: 'sectionBreak',
      },
      { children: [{ text: 'Body 1' }], type: 'p' },
      {
        children: [
          {
            children: [{ text: 'nested break' }],
            orientation: 'landscape',
            type: 'sectionBreak',
          },
        ],
        type: 'blockquote',
      },
      {
        children: [{ text: '' }],
        orientation: 'portrait',
        type: 'legacyBreak',
      },
      { children: [{ text: 'Tail' }], type: 'p' },
    ],
    plugins: [SectionBreakPlugin],
  });

  const assertParity = (label: string) => {
    const actual = editor.read.index(multiTypeIdx);
    const persisted = editor.read.getField(paginationPageField);
    const base = persisted ?? DEFAULT_PAGE_SETTINGS;
    const expected = referenceProjectPageSettings(
      editor.read.value().children,
      base
    );

    assert(
      samePageSettings(actual, expected),
      `${label}: parity mismatch.\nactual=${JSON.stringify(actual)}\nexpected=${JSON.stringify(expected)}`
    );
  };

  // Set base with columns + size + imported sections.
  editor.update((tx) => {
    tx.setField(paginationPageField, {
      columns: { count: 2, fill: 'balance', spacePx: 24 },
      margins: 72,
      preset: 'letter',
      sections: [
        { afterBlockIndex: 0, margins: 72, preset: 'letter' },
        { margins: 48, preset: 'a4' },
      ],
      size: { heightPx: 1056, widthPx: 816 },
    });
  });

  assertParity('initial-multi-type');
  const firstRef = editor.read.index(multiTypeIdx);

  assert(
    firstRef.sections?.length === 3 &&
      firstRef.sections[0].afterBlockIndex === 0 &&
      firstRef.sections[0].columns?.count === 2 &&
      firstRef.sections[0].size?.widthPx === 816 &&
      firstRef.sections[1].afterBlockIndex === 3 &&
      firstRef.sections[2].afterBlockIndex === undefined,
    `multi-type sort + columns/size inheritance failed: ${JSON.stringify(firstRef)}`
  );

  // Typing in paragraph after all breaks -> 0 extract calls, identical ref!
  extractCalls = 0;
  editor.update((tx) => {
    tx.text.insert(' edited', { at: { offset: 4, path: [4, 0] } });
  });
  const afterTyping = editor.read.index(multiTypeIdx);

  assert(
    extractCalls === 0 && afterTyping === firstRef,
    `body typing must trigger 0 recomputes (got ${extractCalls})`
  );

  // Inserting block strictly after highest sectionBreak (index 3) -> 0 extract calls!
  editor.update((tx) => {
    tx.nodes.insert(
      { children: [{ text: 'after last break' }], type: 'p' },
      { at: [5] }
    );
  });
  const afterTailInsert = editor.read.index(multiTypeIdx);

  assert(
    extractCalls === 0 && afterTailInsert === firstRef,
    `insert strictly after last break must trigger 0 recomputes (got ${extractCalls})`
  );

  // Editing nested non-top-level sectionBreak -> recomputes index, Salsa early cutoff keeps same ref!
  editor.update((tx) => {
    tx.text.insert('x', { at: { offset: 0, path: [2, 0, 0] } });
  });
  const afterNestedEdit = editor.read.index(multiTypeIdx);

  assert(
    afterNestedEdit === firstRef,
    'Salsa early cutoff must preserve reference identity when only nested sectionBreak changed'
  );
  assertParity('after-nested-edit');

  // Inserting paragraph at [1] (before legacyBreak at [3]) shifts afterBlockIndex 3 -> 4!
  extractCalls = 0;
  editor.update((tx) => {
    tx.nodes.insert(
      { children: [{ text: 'inserted' }], type: 'p' },
      { at: [1] }
    );
  });
  assertParity('after-pre-break-insert');
  assert(
    extractCalls === 2,
    `expected O(K=2) extract calls on pre-break shift, got ${extractCalls}`
  );

  // Remove both top-level breaks -> preserves imported base.sections!
  editor.update((tx) => {
    tx.nodes.remove({ at: [4] });
    tx.nodes.remove({ at: [0] });
  });
  assertParity('after-removing-all-top-level-breaks');
  assert(
    editor.read.index(multiTypeIdx).sections?.length === 2 &&
      editor.read.index(multiTypeIdx).sections?.[1]?.preset === 'a4',
    'removing last top-level sectionBreak must preserve imported base.sections'
  );

  // 4. 10,000-block work-count gate (0 section breaks AND 3 section breaks near start).
  const blockCount = isLight ? 2000 : 10_000;
  const bigBlocks: Element[] = Array.from({ length: blockCount }, (_, i) =>
    i === 10 || i === 50 || i === 100
      ? {
          children: [{ text: '' }],
          orientation: i === 50 ? 'landscape' : 'portrait',
          type: 'sectionBreak',
        }
      : { children: [{ text: `Paragraph ${i}` }], type: 'p' }
  );
  const bigEditor = createEditor({
    initialValue: bigBlocks,
    plugins: [SectionBreakPlugin],
  });
  let bigExtracts = 0;
  const bigIdx = definePageSettingsIndex('big-doc-page-settings', {
    extractSection: ({ node }) => {
      bigExtracts += 1;

      return extractTestSection(node);
    },
    sectionBreakTypes: 'sectionBreak',
  });

  const initialBig = bigEditor.read.index(bigIdx);

  assert(
    initialBig.sections?.length === 4 && bigExtracts === 3,
    `initial big doc expected 4 sections and 3 extracts, got ${initialBig.sections?.length}/${bigExtracts}`
  );

  bigExtracts = 0;
  // 100 typing commits across the document + 50 structural inserts after index 100 -> ZERO recomputes!
  for (let step = 0; step < 100; step += 1) {
    const targetBlock = (step * 17) % blockCount;

    if (targetBlock === 10 || targetBlock === 50 || targetBlock === 100) {
      continue;
    }
    bigEditor.update((tx) => {
      tx.text.insert('a', { at: { offset: 0, path: [targetBlock, 0] } });
    });
    const cur = bigEditor.read.index(bigIdx);

    assert(cur === initialBig, 'big doc typing must preserve index ref');
  }
  for (let step = 0; step < 50; step += 1) {
    bigEditor.update((tx) => {
      tx.nodes.insert(
        {
          children: [{ text: `Inserted ${step}` }],
          type: 'p',
        },
        { at: [500 + step] }
      );
    });
    const cur = bigEditor.read.index(bigIdx);

    assert(cur === initialBig, 'post-break inserts must preserve index ref');
  }
  assert(
    bigExtracts === 0,
    `10k-block typing + post-break inserts must execute 0 section extracts, got ${bigExtracts}`
  );

  // One pre-break insert at [0] evaluates ONLY K = 3 breaks (not N = 10,000)!
  bigEditor.update((tx) => {
    tx.nodes.insert({ children: [{ text: 'lead' }], type: 'p' }, { at: [0] });
  });
  const shiftedBig = bigEditor.read.index(bigIdx);

  assert(
    bigExtracts === 3 &&
      shiftedBig.sections?.[0]?.afterBlockIndex === 11 &&
      shiftedBig.sections?.[1]?.afterBlockIndex === 51 &&
      shiftedBig.sections?.[2]?.afterBlockIndex === 101,
    `pre-break insert expected K=3 extracts and shifted indices 11/51/101, got extracts=${bigExtracts}`
  );

  assertReached('page-settings-index-10k-zero-scan', bigExtracts === 3);
};

// Check 5: Calibration (prove every oracle catches injected defects)

const runCalibration = () => {
  assertCalibration(
    'grid-aria-catches-zero-based-rowindex',
    'forced failure on 0-based index',
    () => {
      const rowProps = buildGridRowDOMProps(0, 10);

      assert(
        rowProps['aria-rowindex'] === 0,
        'forced failure on 0-based index'
      );
    }
  );

  assertCalibration(
    'role-matrix-catches-textbox-item-role',
    'forced failure on textbox -> article',
    () => {
      const item = resolveVirtualizedFlowItemRole(
        resolveEffectiveRole('textbox')
      );

      assert(item === 'article', 'forced failure on textbox -> article');
    }
  );

  assertCalibration(
    'page-settings-index-catches-stale-afterBlockIndex',
    'forced failure on stale index',
    () => {
      const actual: PageSettings = {
        margins: 72,
        preset: 'letter',
        sections: [{ afterBlockIndex: 10, margins: 72, preset: 'letter' }],
      };
      const expected: PageSettings = {
        margins: 72,
        preset: 'letter',
        sections: [{ afterBlockIndex: 11, margins: 72, preset: 'letter' }],
      };

      assert(
        samePageSettings(actual, expected),
        'forced failure on stale index'
      );
    }
  );
};

runGridAriaInvariants();
runRoleMatrixInvariants();
runJumpCoalescerInvariants();
runPageSettingsIndexInvariants();
runCalibration();

console.log(
  `[virtualized-a11y-chrome-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${BASE_SEED})`
);
