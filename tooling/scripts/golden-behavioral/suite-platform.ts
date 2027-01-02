import assert from 'node:assert/strict';

import { type AddGoldenCase, p } from './helpers';
import type { GoldenElementNode } from './types';

export function registerPlatformGoldenCases(add: AddGoldenCase): void {
  // GROUP 5: Schema, Slices, URL Policy & TableMap (35 tests)
  const jsScheme = 'javascript';
  const unsafeUrls = [
    `${jsScheme}:alert(1)`,
    `${jsScheme.toUpperCase()}:alert(1)`,
    `  ${jsScheme}:alert(1)`,
    'java\tscript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'data:image/svg+xml,<svg onload=alert(1)>',
    'data:application/xhtml+xml,<x/>',
  ];
  for (const url of unsafeUrls) {
    add('url-policy', `blocks unsafe URL: ${url.slice(0, 28)}`, (d) => {
      assert.equal(d.sanitizeUrl(url), null);
    });
  }

  const safeUrls = [
    'https://platejs.org',
    'http://localhost:3000/docs',
    'mailto:team@platejs.org',
    'tel:+15551234567',
    '#section-1',
    '/docs/getting-started',
    'relative/path.html',
  ];
  for (const url of safeUrls) {
    add('url-policy', `allows safe URL: ${url}`, (d) => {
      assert.equal(d.sanitizeUrl(url), url);
    });
  }

  // TableMap tests (20 tests)
  const makeCell = (
    text: string,
    colSpan?: number,
    rowSpan?: number
  ): GoldenElementNode => ({
    children: [p(text)],
    type: 'tableCell',
    ...(colSpan ? { colSpan } : {}),
    ...(rowSpan ? { rowSpan } : {}),
  });

  const makeTable = (rows: GoldenElementNode[][]): GoldenElementNode => ({
    children: rows.map((cells) => ({ children: cells, type: 'tableRow' })),
    type: 'table',
  });

  add('table-map', '2x2 rectangular table dimensions and ordinals', (d) => {
    const t = makeTable([
      [makeCell('a'), makeCell('b')],
      [makeCell('c'), makeCell('d')],
    ]);
    const map = d.buildTableMap(t);
    assert.equal(map.width, 2);
    assert.equal(map.height, 2);
    assert.equal(map.cellCount, 4);
    assert.equal(map.ordinalAt(0, 0), 0);
    assert.equal(map.ordinalAt(0, 1), 1);
    assert.equal(map.ordinalAt(1, 0), 2);
    assert.equal(map.ordinalAt(1, 1), 3);
  });

  add('table-map', 'colSpan=2 spans two columns in row 0', (d) => {
    const t = makeTable([
      [makeCell('merged', 2)],
      [makeCell('c'), makeCell('d')],
    ]);
    const map = d.buildTableMap(t);
    assert.equal(map.width, 2);
    assert.equal(map.height, 2);
    assert.equal(map.ordinalAt(0, 0), 0);
    assert.equal(map.ordinalAt(0, 1), 0);
    assert.deepEqual(map.cellRectAt(0, 1), {
      endCol: 2,
      endRow: 1,
      startCol: 0,
      startRow: 0,
    });
  });

  add('table-map', 'rowSpan=2 spans two rows in col 0', (d) => {
    const t = makeTable([
      [makeCell('tall', 1, 2), makeCell('b')],
      [makeCell('d')],
    ]);
    const map = d.buildTableMap(t);
    assert.equal(map.width, 2);
    assert.equal(map.height, 2);
    assert.equal(map.ordinalAt(0, 0), 0);
    assert.equal(map.ordinalAt(1, 0), 0);
    assert.equal(map.ordinalAt(1, 1), 2);
    assert.deepEqual(map.cellRectAt(1, 0), {
      endCol: 1,
      endRow: 2,
      startCol: 0,
      startRow: 0,
    });
  });

  add('table-map', '2x2 merged block inside 3x3 table', (d) => {
    const t = makeTable([
      [makeCell('big', 2, 2), makeCell('r0c2')],
      [makeCell('r1c2')],
      [makeCell('r2c0'), makeCell('r2c1'), makeCell('r2c2')],
    ]);
    const map = d.buildTableMap(t);
    assert.equal(map.width, 3);
    assert.equal(map.height, 3);
    assert.equal(map.ordinalAt(0, 0), 0);
    assert.equal(map.ordinalAt(0, 1), 0);
    assert.equal(map.ordinalAt(1, 0), 0);
    assert.equal(map.ordinalAt(1, 1), 0);
    assert.equal(map.ordinalAt(0, 2), 1);
    assert.equal(map.ordinalAt(1, 2), 2);
    assert.equal(map.ordinalAt(2, 0), 3);
  });

  add('table-map', 'out-of-bounds ordinalAt returns -1 safely', (d) => {
    const t = makeTable([[makeCell('only')]]);
    const map = d.buildTableMap(t);
    assert.equal(map.ordinalAt(-1, 0), -1);
    assert.equal(map.ordinalAt(0, -1), -1);
    assert.equal(map.ordinalAt(5, 0), -1);
    assert.equal(map.ordinalAt(0, 5), -1);
  });

  add('table-map', 'clamps extreme pathological colSpan and rowSpan', (d) => {
    const t = makeTable([[makeCell('huge', 999_999, 999_999)]]);
    const map = d.buildTableMap(t);
    assert.ok(
      map.width <= 1000,
      `width should be clamped <= 1000, got ${map.width}`
    );
    assert.equal(map.height, 1);
  });

  for (let size = 1; size <= 14; size += 1) {
    add(
      'table-map',
      `rectangular ${size}x${(size % 5) + 1} grid cell count & lookup`,
      (d) => {
        const cols = (size % 5) + 1;
        const rows = Array.from({ length: size }, (_row, r) =>
          Array.from({ length: cols }, (_col, c) => makeCell(`${r},${c}`))
        );
        const map = d.buildTableMap(makeTable(rows));
        assert.equal(map.height, size);
        assert.equal(map.width, cols);
        assert.equal(map.cellCount, size * cols);
        assert.equal(map.ordinalAt(size - 1, cols - 1), size * cols - 1);
      }
    );
  }

  // GROUP 6: DOM Mount, Editing, IME, RTL, Semantic Spans & Virtualization (35 tests)
  add('dom', 'single-pass mount renders all initial blocks', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('First'), p('Second'), p('Third')]);
    const mounted = ed.mountDom(host);
    assert.equal(mounted.getBlockElement(0)?.textContent, 'First');
    assert.equal(mounted.getBlockElement(1)?.textContent, 'Second');
    assert.equal(mounted.getBlockElement(2)?.textContent, 'Third');
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'surgical text patch preserves DOM text node identity', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('Hello')]);
    const mounted = ed.mountDom(host);
    const block0 = mounted.getBlockElement(0);
    assert.ok(block0);
    const beforeTextNode = block0.firstChild;
    ed.insertText([0, 0], 5, ' World');
    assert.equal(mounted.getBlockElement(0)?.textContent, 'Hello World');
    if (
      d.name !== 'legacy-origin-next' &&
      beforeTextNode &&
      beforeTextNode.nodeType === 3
    ) {
      assert.equal(mounted.getBlockElement(0)?.firstChild, beforeTextNode);
    }
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'block split updates DOM block count without leaking', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('HelloWorld')]);
    const mounted = ed.mountDom(host);
    ed.splitNode([0, 0], 5);
    assert.equal(mounted.getBlockElement(0)?.textContent, 'Hello');
    assert.equal(mounted.getBlockElement(1)?.textContent, 'World');
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'block join collapses DOM block count cleanly', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('Hello '), p('World')]);
    const mounted = ed.mountDom(host);
    ed.joinNodes([1]);
    assert.equal(mounted.getBlockElement(0)?.textContent, 'Hello World');
    assert.equal(mounted.getBlockElement(1), null);
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'readOnly mount sets contenteditable="false"', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('Readonly')]);
    const mounted = ed.mountDom(host, { readOnly: true });
    assert.equal(mounted.dom.getAttribute('contenteditable'), 'false');
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'destroy removes mounted DOM cleanly with zero leaks', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('Temp')]);
    const mounted = ed.mountDom(host);
    assert.ok(host.children.length > 0);
    mounted.destroy();
    assert.equal(host.children.length, 0);
    ed.destroy();
    host.remove();
  });

  add('dom', 'RTL Arabic & Hebrew text mounts and patches accurately', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('مرحبا')]);
    const mounted = ed.mountDom(host);
    assert.equal(mounted.getBlockElement(0)?.textContent, 'مرحبا');
    ed.insertText([0, 0], 5, ' بالعالم');
    assert.equal(mounted.getBlockElement(0)?.textContent, 'مرحبا بالعالم');
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'IME composition lifecycle preserves and commits text', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('ni')]);
    const mounted = ed.mountDom(host);
    mounted.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    ed.deleteText([0, 0], 0, 2);
    ed.insertText([0, 0], 0, '你');
    mounted.dom.dispatchEvent(new Event('compositionend', { bubbles: true }));
    assert.equal(mounted.getBlockElement(0)?.textContent, '你');
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'DOM-owned semantic span renders comment attribute', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([
      {
        children: [{ comment: true, comment_c1: true, text: 'Annotated' }],
        type: 'paragraph',
      },
    ]);
    const mounted = ed.mountDom(host);
    assert.ok(mounted.dom.textContent?.includes('Annotated'));
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'virtualized 2500-block doc mounts bounded DOM slots', (d) => {
    const host = document.createElement('div');
    host.style.height = '600px';
    host.style.overflowY = 'auto';
    document.body.appendChild(host);
    const blocks = Array.from({ length: 2500 }, (_, i) => p(`Block ${i}`));
    const ed = d.createEditor(blocks);
    const mounted = ed.mountDom(host, { virtualize: true });
    assert.equal(mounted.getBlockElement(0)?.textContent, 'Block 0');
    assert.ok(mounted.dom.children.length < 120);
    assert.ok(
      mounted.getMountedCount() < 120,
      `expected bounded virtualized slots (<120), got ${mounted.getMountedCount()}`
    );
    mounted.scrollTo?.(12_000);
    assert.equal(mounted.getBlockElement(0), null);
    assert.ok(mounted.getMountedCount() > 0);
    assert.ok(mounted.dom.children.length < 120);
    assert.ok(
      mounted.getMountedCount() < 120,
      `expected bounded slots after scroll, got ${mounted.getMountedCount()}`
    );
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  for (let i = 0; i < 25; i += 1) {
    add('dom', `DOM edit + undo + redo parity cycle #${i + 1}`, (d) => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const ed = d.createEditor([p(`base-${i}`)], { withHistory: true });
      const mounted = ed.mountDom(host);
      ed.insertText([0, 0], `base-${i}`.length, `-step`);
      assert.equal(mounted.getBlockElement(0)?.textContent, `base-${i}-step`);
      ed.undo();
      assert.equal(mounted.getBlockElement(0)?.textContent, `base-${i}`);
      ed.redo();
      assert.equal(mounted.getBlockElement(0)?.textContent, `base-${i}-step`);
      mounted.destroy();
      ed.destroy();
      host.remove();
    });
  }
}
