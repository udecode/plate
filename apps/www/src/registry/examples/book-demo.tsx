'use client';

import { BookStudioWorkspace } from '@/registry/components/editor/book-studio';

export default function BookDemo() {
  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="book-demo"
    >
      <BookStudioWorkspace />
    </div>
  );
}
