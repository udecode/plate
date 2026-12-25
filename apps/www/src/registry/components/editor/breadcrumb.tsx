'use client';

import { cn } from 'cn';
import { FileTextIcon } from 'lucide-react';
import {
  type EditorElementProps,
  EditorElement,
  usePluginStore,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import {
  BaseBreadcrumbBlockPlugin,
  type BreadcrumbItem,
} from './breadcrumb-plugin';

export const BreadcrumbBlockPlugin = BaseBreadcrumbBlockPlugin;

type BreadcrumbBlockContextValue = {
  items: readonly BreadcrumbItem[];
  onNavigate?: (item: BreadcrumbItem) => void;
  renderIcon?: (item: BreadcrumbItem) => React.ReactNode;
};

const BreadcrumbBlockContext =
  React.createContext<BreadcrumbBlockContextValue | null>(null);

/** Supplies the live page trail and navigation to every breadcrumb block. */
export function BreadcrumbBlockProvider({
  children,
  items,
  onNavigate,
  renderIcon,
}: BreadcrumbBlockContextValue & { children: React.ReactNode }) {
  const value = React.useMemo(
    () => ({ items, onNavigate, renderIcon }),
    [items, onNavigate, renderIcon]
  );

  return (
    <BreadcrumbBlockContext.Provider value={value}>
      {children}
    </BreadcrumbBlockContext.Provider>
  );
}

export function BreadcrumbBlockItem({
  current,
  icon,
  item,
  onNavigate,
}: {
  current: boolean;
  icon?: React.ReactNode;
  item: BreadcrumbItem;
  onNavigate?: (item: BreadcrumbItem) => void;
}) {
  const content = (
    <>
      {icon ? (
        <span className="flex size-4 shrink-0 items-center justify-center">
          {icon}
        </span>
      ) : null}
      <span className="truncate">{item.title || 'Untitled'}</span>
    </>
  );
  const className = 'flex h-6 max-w-[200px] items-center gap-1 rounded-sm px-1';

  if (current || !onNavigate) {
    return (
      <span
        aria-current={current ? 'page' : undefined}
        className={cn(className, current && 'font-medium text-foreground')}
      >
        {content}
      </span>
    );
  }

  return (
    <button
      className={cn(
        className,
        'cursor-pointer transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
      )}
      type="button"
      onClick={() => onNavigate(item)}
      onMouseDown={(event) => event.preventDefault()}
    >
      {content}
    </button>
  );
}

const EMPTY_ITEMS: readonly BreadcrumbItem[] = [];

export function BreadcrumbBlockElement(
  props: EditorElementProps<typeof BreadcrumbBlockPlugin>
) {
  const context = React.useContext(BreadcrumbBlockContext);
  const stateItems = usePluginStore<
    typeof BreadcrumbBlockPlugin,
    readonly BreadcrumbItem[] | undefined
  >(BreadcrumbBlockPlugin, 'items');
  const items = context?.items ?? stateItems ?? EMPTY_ITEMS;

  return (
    <EditorElement
      {...props}
      className="group/selected py-1"
      data-slot="breadcrumb"
    >
      <nav
        aria-label="Breadcrumb"
        className="flex flex-wrap items-center gap-0.5 rounded-md text-sm text-muted-foreground in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-offset-2"
        contentEditable={false}
      >
        {items.length === 0 ? (
          <span className="flex h-6 items-center gap-1.5 px-1">
            <FileTextIcon className="size-4" />
            Breadcrumb shows this page's location
          </span>
        ) : (
          items.map((item, index) => (
            <React.Fragment key={item.id}>
              {index > 0 ? (
                <span
                  aria-hidden="true"
                  className="px-0.5 text-muted-foreground/50"
                >
                  /
                </span>
              ) : null}
              <BreadcrumbBlockItem
                current={index === items.length - 1}
                icon={context?.renderIcon?.(item)}
                item={item}
                onNavigate={context?.onNavigate}
              />
            </React.Fragment>
          ))
        )}
      </nav>
      {props.children}
    </EditorElement>
  );
}

export const BreadcrumbBlockKit = [
  BreadcrumbBlockPlugin,
  nodeView({
    component: BreadcrumbBlockElement,
    hydrate: 'eager',
    type: BreadcrumbBlockPlugin.key,
  }),
];
