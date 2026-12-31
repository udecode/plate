'use client';

import { cn } from 'cn';
import * as React from 'react';
import { createPortal } from 'react-dom';

export function ToolbarSplitButton({
  className,
  pressed,
  ...props
}: React.ComponentPropsWithoutRef<'div'> & { pressed?: boolean }) {
  return (
    <div
      className={cn('group flex gap-0 px-0 hover:bg-transparent', className)}
      data-pressed={pressed || undefined}
      data-slot="toolbar-split-button"
      role="group"
      {...props}
    />
  );
}

export type FixedToolbarOverflow = {
  lastVisibleGroupId: string | null;
  /** The open overflow tray, or null while it is closed. */
  overflowContainer: HTMLElement | null;
  overflowItems: ReadonlyMap<
    string,
    { order: number; rowBreakBefore?: boolean; separatorBefore: boolean }
  >;
  /** Marks presses and focus inside portaled tray items as inside the tray. */
  overflowTreeProps: Pick<
    React.DOMAttributes<HTMLElement>,
    'onFocusCapture' | 'onPointerDownCapture' | 'onTouchStartCapture'
  >;
};

export const FixedToolbarOverflowContext =
  React.createContext<FixedToolbarOverflow | null>(null);
const FixedToolbarInOverflowContext = React.createContext(false);
export const useIsInFixedToolbarOverflow = () =>
  React.useContext(FixedToolbarInOverflowContext);

function flattenToolbarItems(
  children: React.ReactNode,
  prefix = ''
): Array<{ key: string; node: React.ReactNode }> {
  return React.Children.toArray(children).flatMap((node, index) => {
    const isElement = React.isValidElement<React.PropsWithChildren>(node);
    const key = `${prefix}${(isElement && node.key) || index}`;

    return isElement && node.type === React.Fragment
      ? flattenToolbarItems(node.props.children, `${key}/`)
      : [{ key, node }];
  });
}

export function ToolbarGroup({
  children,
  className,
}: React.ComponentProps<'div'>) {
  const overflow = React.useContext(FixedToolbarOverflowContext);
  const groupId = React.useId();

  const renderItem = ({
    key,
    node,
  }: {
    key: string;
    node: React.ReactNode;
  }) => {
    const itemId = `${groupId}${key}`;
    const inTray = overflow?.overflowItems.get(itemId);
    const marks = {
      'data-fixed-toolbar-group': groupId,
      'data-fixed-toolbar-item': itemId,
    };
    if (!inTray) {
      return (
        <div key={key} className="inline-flex shrink-0 items-center" {...marks}>
          {node}
        </div>
      );
    }

    const { order, rowBreakBefore, separatorBefore } = inTray;

    return (
      <React.Fragment key={key}>
        <span {...marks} hidden />
        {overflow?.overflowContainer &&
          createPortal(
            <FixedToolbarInOverflowContext.Provider value>
              {(rowBreakBefore || separatorBefore) && (
                <div
                  aria-hidden="true"
                  className={
                    rowBreakBefore
                      ? 'my-0.5 h-px w-full bg-border/70'
                      : 'mx-0.5 h-5 w-px shrink-0 bg-border'
                  }
                  data-slot="fixed-toolbar-overflow-separator"
                  style={{ order: order * 2 - 1 }}
                />
              )}
              <div
                {...overflow.overflowTreeProps}
                className="flex shrink-0 items-center"
                style={{ order: order * 2 }}
              >
                {node}
              </div>
            </FixedToolbarInOverflowContext.Provider>,
            overflow.overflowContainer
          )}
      </React.Fragment>
    );
  };

  return (
    <div
      className={cn(
        'group/toolbar-group',
        'relative hidden shrink-0 items-center has-[button]:flex',
        className
      )}
    >
      <div className="flex shrink-0 items-center">
        {overflow ? flattenToolbarItems(children).map(renderItem) : children}
      </div>
      <div
        className={cn(
          'mx-1.5 h-5 w-px bg-border group-last/toolbar-group:hidden!',
          overflow?.lastVisibleGroupId === groupId && 'hidden'
        )}
        aria-hidden="true"
        data-slot="toolbar-group-separator"
      />
    </div>
  );
}

export function ToolbarMenuGroup({
  children,
  className,
  label,
  ...props
}: React.ComponentProps<'div'> & { label?: string }) {
  return (
    <div
      role="group"
      {...props}
      className={cn(
        'hidden',
        'group/menu-group my-1.5 border-border',
        'has-[[data-slot=color-picker-swatch-item]]:block has-[[role=gridcell]]:block has-[[role=menuitem]]:block has-[[role=menuitemcheckbox]]:block has-[[role=menuitemradio]]:block has-[[role=option]]:block',
        '[[role=group]:has([role=gridcell],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[data-slot=color-picker-swatch-item])~&]:border-t',
        '[[role=group]:has([role=gridcell],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[data-slot=color-picker-swatch-item])~&]:border-solid',
        '[[role=group]:has([role=gridcell],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[data-slot=color-picker-swatch-item])~&]:pt-1.5',
        className
      )}
    >
      {label && (
        <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground select-none">
          {label}
        </div>
      )}
      {children}
    </div>
  );
}
