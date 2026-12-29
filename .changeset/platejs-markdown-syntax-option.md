---
'platejs': patch
---

- Read and write Markdown without `unified`, `remark-parse`, `remark-stringify`, or another remark package
- Add `syntax` to `MarkdownPlugin` to turn on GFM, math, emoji, CJK emphasis, and MDX
- Add `processor` to `MarkdownPlugin` for a parser with your own tokenizers, and refuse remark plugins that bring a tokenizer in `remarkPlugins`
- Keep comments, link definitions, and the lines around an edit as they are when you save a document into its Markdown source
- Refuse a spread or an expression on a mapped MDX component under `lossPolicy: 'reject'` when the document cannot hold it, instead of dropping it or writing it as text
- Refuse a mapped component property named `type` or `children`; use another name with `attributes`, such as `attributes: { tone: 'type' }`
- Report half of a UTF-16 surrogate pair as `markdown-malformed-text`
- Write `| --- |` below the header of a new table when `tablePipeAlign` is `false`
- Apply the default `allowedSchemes` of `LinkPlugin` in conversions without an editor, and its configured list in Live Markdown
- Require the optional peer `entities` to read Markdown outside a browser

**Migration:** Replace the remark plugins that add syntax with `syntax`, and uninstall the remark packages that you no longer import:

```tsx
import { get as getEmoji } from 'node-emoji';
import { MarkdownPlugin } from 'platejs/markdown';

MarkdownPlugin.configure({
  syntax: { cjk: true, emoji: getEmoji, gfm: true, math: true },
});
```

Pass a parser that runs your own tokenizers in `processor`:

```tsx
import { MarkdownPlugin } from 'platejs/markdown';
import remarkDirective from 'remark-directive';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

const remark = unified().use(remarkParse).use(remarkDirective).freeze();

MarkdownPlugin.configure({
  processor: () => ({ parse: (source) => remark.parse(source) }),
});
```
