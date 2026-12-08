import { Toaster } from 'sonner';

import { RichTextEditor } from '@/components/editor/rich-text-editor';

export default function Page() {
  return (
    <div className="h-dvh w-full">
      <RichTextEditor />

      <Toaster />
    </div>
  );
}
