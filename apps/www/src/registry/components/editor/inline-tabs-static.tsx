import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { sanitizeInlineTabTitle } from '@/registry/lib/ai-block-engine';

import {
  BaseInlineTabGroupPlugin,
  BaseInlineTabItemPlugin,
} from './inline-tabs-plugin';

/**
 * Without JavaScript nothing can switch tabs, so the server render stacks every
 * tab under its title instead of hiding all but one.
 */
export function InlineTabGroupElementStatic(
  props: EditorElementProps<typeof BaseInlineTabGroupPlugin>
) {
  return (
    <EditorElement
      {...props}
      className="my-2 divide-y divide-border/70 rounded-lg border border-border/80"
      data-slot="inline-tabs"
    >
      {props.children}
    </EditorElement>
  );
}

export function InlineTabItemElementStatic(
  props: EditorElementProps<typeof BaseInlineTabItemPlugin>
) {
  const { element } = props;
  const title = sanitizeInlineTabTitle(
    typeof element.title === 'string' ? element.title : ''
  );

  return (
    <EditorElement
      {...props}
      as="section"
      className="px-4 py-2"
      data-slot="inline-tab"
    >
      <div
        className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
        contentEditable={false}
      >
        {typeof element.iconEmoji === 'string' && element.iconEmoji ? (
          <span aria-hidden="true">{element.iconEmoji}</span>
        ) : null}
        {title}
      </div>
      {props.children}
    </EditorElement>
  );
}

export const InlineTabsStaticKit = [
  BaseInlineTabItemPlugin.configure({ component: InlineTabItemElementStatic }),
  BaseInlineTabGroupPlugin.configure({
    component: InlineTabGroupElementStatic,
  }),
] as const;
