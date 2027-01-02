'use no memo';

import { cn } from 'cn';
import { getPluginStore } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import {
  BaseBreadcrumbBlockPlugin,
  type BreadcrumbItem,
} from './breadcrumb-plugin';

export function BreadcrumbBlockElementStatic(props: EditorElementProps) {
  const rawItems = getPluginStore(props.editor, BaseBreadcrumbBlockPlugin).get(
    'items'
  );
  const items: readonly BreadcrumbItem[] = Array.isArray(rawItems)
    ? (rawItems as readonly BreadcrumbItem[])
    : [];

  return (
    <EditorElement {...props} className="py-1" data-slot="breadcrumb">
      <nav
        aria-label="Breadcrumb"
        className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground"
        contentEditable={false}
      >
        {items.length === 0 ? (
          <span>Breadcrumb</span>
        ) : (
          items.map((item, index) => (
            <React.Fragment key={item.id}>
              {index > 0 ? (
                <span aria-hidden="true" className="text-muted-foreground/50">
                  /
                </span>
              ) : null}
              <span
                aria-current={index === items.length - 1 ? 'page' : undefined}
                className={cn(
                  'max-w-[200px] truncate px-1',
                  index === items.length - 1 && 'font-medium text-foreground'
                )}
              >
                {item.title || 'Untitled'}
              </span>
            </React.Fragment>
          ))
        )}
      </nav>
      {props.children}
    </EditorElement>
  );
}

export const BreadcrumbBlockStaticKit = [
  BaseBreadcrumbBlockPlugin.configure({
    component: BreadcrumbBlockElementStatic,
  }),
] as const;
