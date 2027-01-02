'use client';

import type { DOMSpec } from 'platejs';
import * as React from 'react';

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const HTML_TO_REACT_ATTR: Readonly<Record<string, string>> = {
  class: 'className',
  colspan: 'colSpan',
  for: 'htmlFor',
  readonly: 'readOnly',
  rowspan: 'rowSpan',
  tabindex: 'tabIndex',
};

const parseInlineStyle = (raw: string): React.CSSProperties => {
  const style: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const colon = part.indexOf(':');
    if (colon <= 0) continue;
    const key = part.slice(0, colon).trim();
    const value = part.slice(colon + 1).trim();
    if (!key || !value) continue;
    const prop = key.startsWith('--')
      ? key
      : key.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    style[prop] = value;
  }
  return style;
};

const domSpecAttrsToReactProps = (
  specAttrs: DOMSpec['attrs'] | undefined,
  extra?: Record<string, unknown>
): Record<string, unknown> => {
  const props: Record<string, unknown> = {};
  if (specAttrs) {
    for (const [name, value] of Object.entries(specAttrs)) {
      if (value === undefined || name === 'id') continue;
      if (name === 'style') {
        props.style = parseInlineStyle(value);
      } else {
        props[HTML_TO_REACT_ATTR[name] ?? name] = value;
      }
    }
  }
  if (extra) Object.assign(props, extra);
  return props;
};

function renderSpecNode(
  spec: DOMSpec,
  innerHtml: string,
  key: string,
  isRoot: boolean,
  rootExtra?: Record<string, unknown>
): React.ReactElement {
  const tag = !spec.tag || spec.tag === '#text' ? 'div' : spec.tag;
  const Tag = tag as React.ElementType;
  const props = domSpecAttrsToReactProps(
    spec.attrs,
    isRoot ? rootExtra : undefined
  );
  if (VOID_HTML_TAGS.has(tag)) {
    return <Tag key={key} {...props} />;
  }
  const specChildren = spec.children;
  if (specChildren === undefined) {
    if (isRoot) {
      return (
        <Tag
          key={key}
          {...props}
          // oxlint-disable-next-line react/no-danger -- `toHTML` escapes text content.
          dangerouslySetInnerHTML={{ __html: innerHtml }}
        />
      );
    }
    return <Tag key={key} {...props} />;
  }
  if (specChildren.length === 1 && specChildren[0] === 0) {
    return (
      <Tag
        key={key}
        {...props}
        // oxlint-disable-next-line react/no-danger -- `toHTML` escapes text content.
        dangerouslySetInnerHTML={{ __html: innerHtml }}
      />
    );
  }
  if (specChildren.length === 0) {
    return <Tag key={key} {...props} />;
  }
  return (
    <Tag key={key} {...props}>
      {specChildren.map((child, idx) => {
        if (child === 0) {
          return (
            <span
              key={`${key}:hole:${idx}`}
              style={{ display: 'contents' }}
              // oxlint-disable-next-line react/no-danger -- `toHTML` escapes text content.
              dangerouslySetInnerHTML={{ __html: innerHtml }}
            />
          );
        }
        if (typeof child === 'string') return child;
        return renderSpecNode(child, innerHtml, `${key}:c:${idx}`, false);
      })}
    </Tag>
  );
}

export function renderDrawnDiffBlock(
  spec: DOMSpec,
  innerHtml: string,
  key: string,
  rootExtra?: Record<string, unknown>
): React.ReactElement {
  return renderSpecNode(spec, innerHtml, key, true, rootExtra);
}
