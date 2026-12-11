import { PromptComposer } from '@/registry/blocks/editor-prompt/components/editor/prompt-composer';

export default function Page() {
  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-muted/40 p-3 sm:p-6 dark:bg-muted/15">
      <div className="h-[min(44rem,calc(100dvh-1.5rem))] w-full max-w-5xl overflow-hidden rounded-2xl border bg-background shadow-xs sm:h-[min(44rem,calc(100dvh-3rem))]">
        <PromptComposer />
      </div>
    </div>
  );
}
