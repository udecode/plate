/** What transclusion and search need to know about open documents. A host implements it with its own sessions. */
export interface DocSource<Editor = unknown> {
  editor(id: string): Editor | null;
  subscribe(listener: (id: string) => void): () => void;
}
