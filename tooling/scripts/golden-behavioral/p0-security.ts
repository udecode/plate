import assert from 'node:assert/strict';

import { domElementSpecFacet, provide, recordGet } from 'platejs';

import {
  createEditor,
  definePlugin,
  jsScheme,
  p,
  type RegisterP0Case,
  renderNodesBatchHtml,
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
          provide(domElementSpecFacet, {
            renderer: () => ({ tag: 'script' }),
            type: 'evil-script',
          }),
        ],
      }),
      definePlugin({
        key: 'evil-attrs',
        build: () => [
          provide(domElementSpecFacet, {
            renderer: () => ({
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
        key: 'evil-img',
        build: () => [
          provide(domElementSpecFacet, {
            renderer: () => ({
              attrs: {
                src: `${jsScheme}:alert(5)`,
                srcset: `${jsScheme}:alert(6) 1x`,
              },
              tag: 'img',
              void: true,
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
    assert.ok(html.includes('color:red;'), `stripped safe CSS color: ${html}`);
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

  test('XSS: spec.attrs cannot overwrite protected void/contenteditable attrs', () => {
    const html = renderNodesBatchHtml(
      [{ children: [{ text: '' }], type: 'hr' }],
      0,
      {
        element: () => ({
          attrs: {
            contenteditable: 'true',
            'data-editor-void': 'false',
            style: `background:url(${jsScheme}:alert(1));font-weight:bold`,
          },
          tag: 'div',
          void: true,
        }),
      }
    );
    assert.ok(html.includes('contenteditable="false"'), html);
    assert.ok(html.includes('data-editor-void="true"'), html);
    assert.ok(!html.includes(`${jsScheme}:`), html);
    assert.ok(html.includes('font-weight:bold;'), html);
  });

  test('Semantic spans preserve multi-id comments and suggestions without duplicate attrs', async () => {
    const { data: html } = await renderStaticHtml([
      {
        children: [
          {
            comment_c1: true,
            comment_c2: true,
            suggestion_s1: true,
            suggestion_s2: true,
            text: 'annotated',
          },
        ],
        type: 'paragraph',
      },
    ]);
    assert.ok(html.includes('data-comment-id="c1"'), html);
    assert.ok(html.includes('data-comment-ids="c1 c2"'), html);
    assert.ok(html.includes('data-suggestion-id="s1"'), html);
    assert.ok(html.includes('data-suggestion-ids="s1 s2"'), html);
    assert.equal(html.match(/data-comment-id=/g)?.length, 1);
  });

  test('Prototype pollution: record toString leak and __proto__ root blocked', () => {
    const ed = createEditor({ plugins: [], initialValue: [p('safe')] });
    ed.tx((tx) => tx.setRecord('comments', 'c1', { text: 'ok' }));
    assert.equal(recordGet(ed, 'comments', 'toString'), undefined);
    assert.equal(recordGet(ed, '__proto__', 'polluted'), undefined);
    assert.throws(() => {
      ed.tx((tx) => tx.createRoot('__proto__', [p('evil')]));
    });
    assert.throws(() => {
      ed.tx((tx) => tx.setRecord('__proto__', 'x', 1));
    });
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    ed.destroy();
  });
}
