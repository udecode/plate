import { cn } from 'cn';
import { getLinkHref } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { parseSmartChipUrl } from './smart-chip-engine';
import { BaseSmartChipPlugin } from './smart-chip-plugin';

export function SmartChipStaticElement(
  props: EditorElementProps<typeof BaseSmartChipPlugin>
) {
  const { element } = props;
  const parsed = parseSmartChipUrl(element.url);
  const label = parsed?.fallbackLabel ?? element.url;
  const href = parsed
    ? getLinkHref(parsed.canonicalUrl, { allowedSchemes: ['https'] })
    : undefined;
  const leaf = element.children[0] ?? { text: '' };
  const hasUnderline = leaf.underline === true;
  const hasStrikethrough = leaf.strikethrough === true;

  const badgeClassName = cn(
    'inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 align-baseline font-medium text-xs leading-tight text-foreground no-underline',
    leaf.bold === true && 'font-bold',
    leaf.italic === true && 'italic',
    hasUnderline && hasStrikethrough
      ? '[text-decoration-line:underline_line-through]'
      : cn(hasUnderline && 'underline', hasStrikethrough && 'line-through')
  );

  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        'data-editor-smart-chip-provider': parsed?.provider,
        'data-editor-smart-chip-url': element.url,
        'data-slot': 'smart-chip-static',
      }}
      className="inline-block align-baseline"
    >
      {props.children}
      {href ? (
        <a
          className={badgeClassName}
          href={href}
          rel="noopener noreferrer"
          target="_blank"
        >
          <span>{label}</span>
        </a>
      ) : (
        <span className={badgeClassName}>{label}</span>
      )}
    </EditorElement>
  );
}

export const SmartChipStaticKit = [
  BaseSmartChipPlugin.configure({
    component: SmartChipStaticElement,
  }),
] as const;
