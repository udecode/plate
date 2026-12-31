'use client';

import * as React from 'react';

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetClose as ShadcnSheetClose,
  SheetTrigger as ShadcnSheetTrigger,
  SheetTitle,
} from '@/components/ui/sheet';
import { renderElement, type RenderProp } from '@/registry/lib/render-element';

export function SheetTrigger({
  children,
  render,
  ...props
}: Omit<React.ComponentProps<typeof ShadcnSheetTrigger>, 'asChild'> & {
  render?: RenderProp<React.ComponentProps<'button'>>;
}) {
  return <ShadcnSheetTrigger {...props} {...renderElement(render, children)} />;
}

export function SheetClose({
  children,
  render,
  ...props
}: Omit<React.ComponentProps<typeof ShadcnSheetClose>, 'asChild'> & {
  render?: RenderProp<React.ComponentProps<'button'>>;
}) {
  return <ShadcnSheetClose {...props} {...renderElement(render, children)} />;
}

export {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
};
