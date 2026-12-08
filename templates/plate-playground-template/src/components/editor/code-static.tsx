import type { BaseCodePlugin } from 'platejs';
import { EditorLeaf, type EditorLeafProps } from 'platejs/static';

export function CodeLeafStatic(props: EditorLeafProps<typeof BaseCodePlugin>) {
  return (
    <EditorLeaf
      {...props}
      as="code"
      className="whitespace-pre-wrap rounded-md bg-muted px-[0.3em] py-[0.2em] font-mono text-sm"
    >
      {props.children}
    </EditorLeaf>
  );
}
