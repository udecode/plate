import assert from 'node:assert/strict';

import {
  domElementSpecFacet,
  draw,
  nodeSchema,
  provide,
  recordGet,
  recordSet,
  rootsCreate,
  span,
  toHTML,
} from 'platejs';
import {
  commentsBegin,
  commentsCreate,
  commentsSetActive,
  CommentsPlugin,
} from 'platejs/comments';

import {
  createEditor,
  definePlugin,
  jsScheme,
  p,
  type RegisterP0Case,
  renderStaticHtml,
  sanitizeUrl,
} from './p0-shared';

// Section 1: Security / XSS & Prototype Pollution
export function registerP0SecurityCases(test: RegisterP0Case): void {
  test('XSS: static serializer blocks script, event attrs, javascript src, and style url()', async () => {
    const evilPlugins = [
      definePlugin({
        key: 'evil-script',
        build: () => [
          ...nodeSchema({ type: 'evil-script' }, 'evil-script'),
          provide(domElementSpecFacet, {
            renderer: () => draw({ tag: 'script' }),
            type: 'evil-script',
          }),
        ],
      }),
      definePlugin({
        key: 'evil-attrs',
        build: () => [
          ...nodeSchema({ type: 'evil-attrs' }, 'evil-attrs'),
          provide(domElementSpecFacet, {
            renderer: () =>
              draw({
                attrs: {
                  'data-z': '1',
                  onclick: 'alert(1)',
                  onmouseover: 'alert(2)',
                  srcdoc: '<script>alert(3)</script>',
                  style: `color:red;background:url(${jsScheme}:alert(4))`,
                },
                tag: 'div',
              }),
            type: 'evil-attrs',
          }),
        ],
      }),
      definePlugin({
        key: 'safe-styled',
        build: () => [
          ...nodeSchema({ type: 'safe-styled' }, 'safe-styled'),
          provide(domElementSpecFacet, {
            renderer: () =>
              draw({
                style: { color: 'red' },
                tag: 'div',
              }),
            type: 'safe-styled',
          }),
        ],
      }),
      definePlugin({
        key: 'evil-img',
        build: () => [
          ...nodeSchema({ type: 'evil-img', void: true }, 'evil-img'),
          provide(domElementSpecFacet, {
            renderer: () =>
              draw({
                attrs: {
                  src: `${jsScheme}:alert(5)`,
                  srcset: `${jsScheme}:alert(6) 1x`,
                },
                children: [],
                tag: 'img',
              }),
            type: 'evil-img',
          }),
        ],
      }),
    ];
    const { data: html } = await renderStaticHtml(
      [
        { children: [{ text: 'alert(1)' }], type: 'evil-script' },
        { children: [{ text: 'hi' }], type: 'evil-attrs' },
        { children: [{ text: 'styled' }], type: 'safe-styled' },
        { children: [{ text: '' }], type: 'evil-img' },
      ],
      { plugins: evilPlugins }
    );
    assert.ok(!html.includes('<script'), `emitted script tag: ${html}`);
    assert.ok(!html.includes('onclick'), `emitted onclick: ${html}`);
    assert.ok(!html.includes('onmouseover'), `emitted onmouseover: ${html}`);
    assert.ok(
      !html.includes(`${jsScheme}:`),
      `emitted javascript URL: ${html}`
    );
    assert.ok(!html.includes('srcdoc'), `emitted srcdoc: ${html}`);
    assert.ok(!html.includes('srcset'), `emitted unsafe srcset: ${html}`);
    assert.ok(html.includes('color:red'), `stripped safe CSS color: ${html}`);
    assert.ok(html.includes('data-z="1"'), `stripped safe data-z: ${html}`);
  });

  test('XSS: URL allowlist blocks arbitrary non-allowlisted schemes and data URLs', () => {
    assert.equal(sanitizeUrl('data:text/plain,hello'), null);
    assert.equal(sanitizeUrl('blob:https://example.com/1'), null);
    assert.equal(sanitizeUrl('file:///etc/passwd'), null);
    assert.equal(sanitizeUrl('//evil.com/x'), null);
    assert.equal(sanitizeUrl('https://platejs.org'), 'https://platejs.org');
    assert.equal(sanitizeUrl('/docs/intro'), '/docs/intro');
  });

  test('XSS: draw() strips contenteditable and event handlers while keeping safe attrs', () => {
    const ed = createEditor({
      initialValue: [{ children: [{ text: '' }], type: 'horizontalRule' }],
      plugins: [
        definePlugin({
          key: 'hr-test',
          build: () => [
            ...nodeSchema({ type: 'horizontalRule', void: true }, 'hr-test'),
            provide(domElementSpecFacet, {
              renderer: () =>
                draw({
                  attrs: {
                    contenteditable: 'true',
                    'data-safe': 'ok',
                    onclick: 'alert(1)',
                  },
                  children: [],
                  style: { fontWeight: 'bold' },
                  tag: 'div',
                }),
              type: 'horizontalRule',
            }),
          ],
        }),
      ],
    });
    const html = toHTML(ed, [
      { children: [{ text: '' }], type: 'horizontalRule' },
    ]);
    assert.ok(!html.includes('contenteditable'), html);
    assert.ok(!html.includes('onclick'), html);
    assert.ok(html.includes('data-safe="ok"'), html);
    assert.ok(html.includes('font-weight: bold;'), html);
    ed.destroy();
  });

  test('Semantic spans preserve multi-id comments without duplicate attrs', async () => {
    const ed = createEditor({
      initialValue: [p('annotated')],
      plugins: [CommentsPlugin],
      userId: 'alice',
    });
    const range = span(1, 10);
    assert.equal(commentsBegin(ed, range), true);
    const r1 = await commentsCreate(ed, 'first');
    assert.equal(r1.status, 'applied');
    assert.equal(commentsBegin(ed, range), true);
    const r2 = await commentsCreate(ed, 'second');
    assert.equal(r2.status, 'applied');
    // A new comment is the active one, which looks another way.
    commentsSetActive(ed, []);
    const { data: html } = await renderStaticHtml(ed);
    const marks = html.match(/<mark[^>]*>/g) ?? [];
    assert.equal(marks.length, 1, html);
    assert.ok(marks[0]?.includes('data-highlight="comment"'), html);
    assert.ok(
      marks[0]?.includes(`data-highlight-key="${r1.value} ${r2.value}"`),
      html
    );
    ed.destroy();
  });

  test('Prototype pollution: record toString leak and __proto__ root/record cannot pollute Object.prototype', () => {
    const ed = createEditor({ plugins: [], initialValue: [p('safe')] });
    ed.update((tx) => recordSet(tx, 'comments', 'c1', { text: 'ok' }));
    assert.equal(recordGet(ed, 'comments', 'toString'), undefined);
    assert.equal(recordGet(ed, '__proto__', 'polluted'), undefined);
    ed.updateResult((tx) => rootsCreate(tx, '__proto__', [p('evil')]));
    ed.updateResult((tx) => recordSet(tx, '__proto__', 'x', { polluted: 1 }));
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(recordGet(ed, 'comments', 'toString'), undefined);
    ed.destroy();
  });
}
