import { cn } from 'cn';

/**
 * Printable blank recovery kit for an E2EE room: 12 numbered boxes to fill in
 * by hand, the space ID, and the offline restore command. It never takes a
 * recovery phrase, so it is safe to render on the server.
 */
export function RecoveryKitSheetStatic({
  archiveName,
  className,
  spaceId,
}: {
  archiveName?: string;
  className?: string;
  spaceId: string;
}) {
  const file = archiveName ?? `${spaceId}.platevault.enc`;

  return (
    <article
      className={cn(
        'mx-auto grid w-full max-w-lg gap-5 rounded-xl border border-border bg-background p-6 text-foreground print:border-0 print:p-0',
        className
      )}
      data-slot="recovery-kit-sheet-static"
    >
      <header className="grid gap-1">
        <h2 className="text-lg font-semibold tracking-tight">Recovery kit</h2>
        <p className="text-sm text-muted-foreground">
          Write your 12-word recovery phrase in order with a pen. Keep this
          sheet offline; anyone holding it can open the room&apos;s archives.
        </p>
      </header>

      <ol className="grid grid-flow-col grid-cols-2 grid-rows-6 gap-x-4 gap-y-2">
        {Array.from({ length: 12 }, (_, i) => (
          <li
            className="flex items-end gap-2"
            data-recovery-kit-blank={i + 1}
            key={i}
          >
            <span className="w-4 text-right font-mono text-xs text-muted-foreground tabular-nums">
              {i + 1}
            </span>
            <span className="h-7 flex-1 border-b border-border" />
          </li>
        ))}
      </ol>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Space</dt>
        <dd className="font-mono">{spaceId}</dd>
        <dt className="text-muted-foreground">Archive</dt>
        <dd className="font-mono">{file}</dd>
      </dl>

      <section className="grid gap-1 text-xs">
        <p className="text-muted-foreground">
          To restore with no server, save the words to a file and run:
        </p>
        <code className="block overflow-x-auto rounded-md bg-muted px-2 py-1.5 font-mono text-xs whitespace-nowrap">
          npx tsx e2ee-vault-cli.ts decrypt {file} --out ./recovered
          --phrase-file recovery-kit.txt
        </code>
      </section>
    </article>
  );
}
