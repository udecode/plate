'use client';

import * as React from 'react';

import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger as ShadcnPopoverTrigger,
} from '@/components/ui/popover';
import { renderElement, type RenderProp } from '@/registry/lib/render-element';

export function PopoverTrigger({
  children,
  render,
  ...props
}: Omit<React.ComponentProps<typeof ShadcnPopoverTrigger>, 'asChild'> & {
  render?: RenderProp<React.ComponentProps<'button'>>;
}) {
  return (
    <ShadcnPopoverTrigger {...props} {...renderElement(render, children)} />
  );
}

export {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
};
