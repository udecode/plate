'use client';

import * as React from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogClose as ShadcnDialogClose,
  DialogTrigger as ShadcnDialogTrigger,
  DialogTitle,
} from '@/components/ui/dialog';
import { renderElement, type RenderProp } from '@/registry/lib/render-element';

export function DialogTrigger({
  children,
  render,
  ...props
}: Omit<React.ComponentProps<typeof ShadcnDialogTrigger>, 'asChild'> & {
  render?: RenderProp<React.ComponentProps<'button'>>;
}) {
  return (
    <ShadcnDialogTrigger {...props} {...renderElement(render, children)} />
  );
}

export function DialogClose({
  children,
  render,
  ...props
}: Omit<React.ComponentProps<typeof ShadcnDialogClose>, 'asChild'> & {
  render?: RenderProp<React.ComponentProps<'button'>>;
}) {
  return <ShadcnDialogClose {...props} {...renderElement(render, children)} />;
}

export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogTitle,
};
