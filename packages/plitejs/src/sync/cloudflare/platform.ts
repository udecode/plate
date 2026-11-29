/** Primitive value accepted by Cloudflare Durable Object SQLite bindings. */
export type SqlValue = ArrayBuffer | number | string | null;

/** Minimal SQLite storage interface of a Cloudflare Durable Object state. */
export type RoomStorage = {
  readonly sql: {
    exec(
      query: string,
      ...bindings: SqlValue[]
    ): Iterable<Record<string, SqlValue>> & {
      toArray(): Array<Record<string, SqlValue>>;
    };
  };
  transactionSync<T>(write: () => T): T;
};

/** Hibernatable WebSocket interface accepted by a Cloudflare Durable Object room. */
export type RoomSocket = {
  close(code?: number, reason?: string): void;
  deserializeAttachment(): unknown;
  send(message: string): void;
  serializeAttachment(value: unknown): void;
};

/** Minimal Durable Object state interface required by `syncRoom`. */
export type RoomState = {
  acceptWebSocket(socket: RoomSocket): void;
  getWebSockets(): RoomSocket[];
  readonly id: Readonly<{ name?: string }>;
  readonly storage: RoomStorage;
};
