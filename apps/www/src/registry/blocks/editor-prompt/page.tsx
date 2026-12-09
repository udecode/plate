import { PromptComposer } from '@/registry/blocks/editor-prompt/components/editor/prompt-composer';

export default function Page() {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col justify-center p-4 sm:p-6 md:p-10">
      <PromptComposer />
    </div>
  );
}
