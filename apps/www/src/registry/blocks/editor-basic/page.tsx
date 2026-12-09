import { RichTextEditor } from '@/registry/blocks/editor-basic/components/editor/rich-text-editor';

export default function Page() {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col justify-center p-4 sm:p-6 md:p-10">
      <RichTextEditor />
    </div>
  );
}
