import assert from 'node:assert/strict';

import { type AddGoldenCase, p } from './helpers';

export function registerCollabReactGoldenCases(add: AddGoldenCase): void {
  // GROUP 7: React Portals, Static Serialization & Sync/Collab Convergence (25 tests)
  add('static', 'serializes plain paragraph to HTML', async (d) => {
    const html = await d.serializeStaticHtml([p('Hello Static')]);
    assert.ok(html.includes('Hello Static'));
    assert.ok(html.includes('<p'));
  });

  add('static', 'escapes XSS script tags in static HTML', async (d) => {
    const html = await d.serializeStaticHtml([
      p('<script>alert("xss")</script>'),
    ]);
    assert.equal(html.includes('<script>'), false);
    assert.ok(html.includes('&lt;script&gt;'));
  });

  add('static', 'serializes bold and italic marks', async (d) => {
    const html = await d.serializeStaticHtml([
      {
        children: [
          { bold: true, text: 'Strong' },
          { italic: true, text: 'Em' },
        ],
        type: 'paragraph',
      },
    ]);
    assert.ok(html.includes('Strong'));
    assert.ok(html.includes('Em'));
  });

  add('static', 'serializes multiple blocks in document order', async (d) => {
    const html = await d.serializeStaticHtml([
      p('Alpha'),
      p('Beta'),
      p('Gamma'),
    ]);
    assert.ok(html.indexOf('Alpha') < html.indexOf('Beta'));
    assert.ok(html.indexOf('Beta') < html.indexOf('Gamma'));
  });

  add('static', 'serializes named root independently', async (d) => {
    const html = await d.serializeStaticHtml(
      {
        children: [p('Main Body')],
        roots: { footer: [p('Footer Note')] },
      },
      { root: 'footer' }
    );
    assert.ok(html.includes('Footer Note'));
    assert.equal(html.includes('Main Body'), false);
  });

  for (let i = 0; i < 5; i += 1) {
    add('static', `static HTML escape fuzz #${i + 1}`, async (d) => {
      const dangerous = `a < b & c > d "quote" 'apos' #${i}`;
      const html = await d.serializeStaticHtml([p(dangerous)]);
      assert.ok(html.includes('&lt;'));
      assert.ok(html.includes('&amp;'));
      assert.ok(html.includes('&gt;'));
    });
  }

  add(
    'react-portals',
    'mounts void, inline, and nested widget portals with zero sibling rerender on typing',
    async (d) => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const ed = d.createEditor([
        p('Typed text'),
        { children: [{ text: '' }], type: 'widget-void' },
        {
          children: [
            { text: 'Before ' },
            { children: [{ text: '' }], type: 'widget-inline' },
            { text: ' After' },
          ],
          type: 'paragraph',
        },
        {
          children: [{ children: [{ text: '' }], type: 'widget-nested' }],
          type: 'blockquote',
        },
      ]);
      const handle = await d.renderReactPortals(ed, host);
      assert.equal(handle.hasVoidWidget(), true);
      assert.equal(handle.hasInlineWidget(), true);
      assert.equal(handle.hasNestedWidget(), true);
      const beforeVoid = handle.getVoidWidgetRenders();
      const beforeInline = handle.getInlineWidgetRenders();
      const beforeNested = handle.getNestedWidgetRenders();
      ed.insertText([0, 0], 10, ' more');
      await Promise.resolve();
      assert.equal(handle.getVoidWidgetRenders(), beforeVoid);
      assert.equal(handle.getInlineWidgetRenders(), beforeInline);
      assert.equal(handle.getNestedWidgetRenders(), beforeNested);
      handle.destroy();
      ed.destroy();
      host.remove();
    }
  );

  // Collab TP-1 convergence (14 tests)
  const collabScenarios: Array<{
    readonly a: Array<{
      readonly insert: string;
      readonly offset: number;
      readonly remove: number;
    }>;
    readonly b: Array<{
      readonly insert: string;
      readonly offset: number;
      readonly remove: number;
    }>;
    readonly init: string;
    readonly name: string;
  }> = [
    {
      a: [{ insert: 'A', offset: 0, remove: 0 }],
      b: [{ insert: 'B', offset: 5, remove: 0 }],
      init: 'hello',
      name: 'disjoint head and tail inserts',
    },
    {
      a: [{ insert: 'X', offset: 2, remove: 0 }],
      b: [{ insert: 'Y', offset: 2, remove: 0 }],
      init: 'abcd',
      name: 'same-offset concurrent inserts',
    },
    {
      a: [{ insert: '', offset: 0, remove: 2 }],
      b: [{ insert: 'Z', offset: 4, remove: 0 }],
      init: 'abcdef',
      name: 'delete before insert',
    },
    {
      a: [{ insert: '123', offset: 1, remove: 0 }],
      b: [{ insert: '', offset: 3, remove: 2 }],
      init: 'abcdef',
      name: 'insert before delete',
    },
    {
      a: [{ insert: '', offset: 1, remove: 3 }],
      b: [{ insert: '', offset: 2, remove: 3 }],
      init: '0123456',
      name: 'overlapping deletes',
    },
    {
      a: [{ insert: 'foo', offset: 0, remove: 3 }],
      b: [{ insert: 'bar', offset: 3, remove: 3 }],
      init: '123456',
      name: 'adjacent replacements',
    },
    {
      a: [{ insert: '!', offset: 5, remove: 0 }],
      b: [{ insert: '', offset: 0, remove: 5 }],
      init: 'hello',
      name: 'delete entire string vs tail insert',
    },
    {
      a: [
        { insert: '1', offset: 0, remove: 0 },
        { insert: '2', offset: 1, remove: 0 },
      ],
      b: [{ insert: '9', offset: 4, remove: 0 }],
      init: 'test',
      name: 'multi-step peer A vs single-step peer B',
    },
    {
      a: [{ insert: '🚀', offset: 1, remove: 0 }],
      b: [{ insert: '✨', offset: 3, remove: 0 }],
      init: 'abcd',
      name: 'emoji surrogate concurrent inserts',
    },
    {
      a: [{ insert: '你好', offset: 0, remove: 0 }],
      b: [{ insert: '世界', offset: 2, remove: 0 }],
      init: '中英',
      name: 'CJK concurrent inserts',
    },
    {
      a: [{ insert: '', offset: 2, remove: 1 }],
      b: [{ insert: '', offset: 2, remove: 1 }],
      init: 'abcde',
      name: 'identical concurrent single-char deletes',
    },
    {
      a: [{ insert: 'XX', offset: 2, remove: 2 }],
      b: [{ insert: 'YY', offset: 2, remove: 2 }],
      init: 'abcdef',
      name: 'overlapping replacements at same range',
    },
    {
      a: [{ insert: 'head-', offset: 0, remove: 0 }],
      b: [{ insert: '-tail', offset: 4, remove: 0 }],
      init: 'body',
      name: 'prefix and suffix additions',
    },
    {
      a: [{ insert: 'mid', offset: 3, remove: 0 }],
      b: [{ insert: '', offset: 1, remove: 4 }],
      init: 'abcdef',
      name: 'insert inside concurrent delete range',
    },
  ];

  for (const sc of collabScenarios) {
    add('collab', `TP-1 convergence: ${sc.name}`, (d) => {
      const res = d.testCollabConvergence(sc.init, sc.a, sc.b);
      assert.equal(
        res.converged,
        true,
        `peers diverged: A="${res.textA}" vs B="${res.textB}"`
      );
      assert.equal(res.textA, res.textB);
    });
  }
}
