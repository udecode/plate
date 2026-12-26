import { cell, type EditorComparisonGroup, no, row } from './types.ts';

export const EDITOR_WORKSPACE_COMPARISON_GROUP: EditorComparisonGroup = {
  id: 'workspace',
  label: { cn: '本地优先与工作区', en: 'Local-first & workspace' },
  rows: [
    row(
      'local-oplog',
      { cn: '离线操作日志与冷合并', en: 'Offline oplog & cold merge' },
      [
        cell('yes', 'MIT oplog', {
          cn: 'platejs/sync：无锁 IndexedDB 适配器、可自定义的 StorageAdapter 契约、因果操作日志、浅快照与三路冷合并',
          en: 'platejs/sync ships a lock-free IndexedDB adapter, a StorageAdapter contract for custom stores, a causal oplog, shallow snapshots, and cold three-way merge',
        }),
        cell('partial', 'y-indexeddb', {
          cn: '浏览器离线存储依赖第三方 y-indexeddb（基于 Yjs）；Hocuspocus SQLite 仅用于服务端',
          en: 'Browser offline storage pairs third-party y-indexeddb with Yjs; Hocuspocus SQLite is server-side only',
        }),
        cell('partial', 'y-indexeddb', {
          cn: '浏览器离线存储依赖第三方 y-indexeddb 与 Yjs',
          en: 'Browser offline storage relies on third-party y-indexeddb with Yjs',
        }),
        cell('partial', 'DIY / Yjs', {
          cn: '需组合 @lexical/yjs（含实验性离线持久化）与 y-indexeddb 或自建存储',
          en: 'Pairs @lexical/yjs (with experimental offline persistence) with y-indexeddb or custom storage',
        }),
        cell('partial', 'DIY'),
        no,
        no,
        cell('partial', 'DIY'),
        cell('partial', 'DIY / Yjs', {
          cn: '协作基于 Yjs provider，无内置离线操作日志',
          en: 'Uses Yjs providers for collaboration; no built-in offline oplog',
        }),
      ],
      '/docs/local-sync'
    ),
    row(
      'e2ee-rooms',
      { cn: '主权端到端加密房间', en: 'Sovereign E2EE rooms' },
      [
        cell('yes', 'MIT E2EE', {
          cn: 'WebCrypto Ed25519/X25519/AES-256-GCM 密钥轮换、零知识盲中继、SAS/QR 配对与 Shamir M-of-N 恢复保险库',
          en: 'WebCrypto Ed25519/X25519/AES-256-GCM epochs, zero-knowledge blind relay, SAS/QR pairing, and Shamir M-of-N recovery vault',
        }),
        cell('no', '', {
          cn: 'Tiptap Cloud 提供服务端 TLS 与静态加密，非客户端端到端加密',
          en: 'Tiptap Cloud provides server-side TLS and encryption at rest, not client-side E2EE',
        }),
        no,
        no,
        no,
        no,
        no,
        no,
        no,
      ],
      '/docs/local-sync#end-to-end-encryption-and-blind-relay'
    ),
    row(
      'workspace-graph',
      { cn: '多文档工作区图谱', en: 'Multi-doc workspace graph' },
      [
        cell('yes', 'MIT graph', {
          cn: 'platejs/labs/workspace：按需句柄与显式回收、反向链接与环检测图谱、增量索引、多文档原子事务与 Shape 部分同步',
          en: 'platejs/labs/workspace provides lazy handles with explicit eviction, a backlink and cycle graph, incremental indexes, atomic multi-doc transactions, and Shape partial sync',
        }),
        no,
        no,
        no,
        no,
        no,
        no,
        no,
        no,
      ],
      '/docs/workspace'
    ),
    row(
      'workspace-query',
      { cn: '本地 SQLite FTS5 检索', en: 'Local SQLite FTS5 search' },
      [
        cell('yes', 'MIT FTS5', {
          cn: 'platejs/labs/workspace/query：可重建 SQLite 缓存、BM25 全文检索、JSON1 生成列、游标分页与记录聚合',
          en: 'platejs/labs/workspace/query maintains a disposable SQLite cache with BM25 full-text search, JSON1 generated columns, cursor pagination, and record rollups',
        }),
        no,
        no,
        no,
        no,
        no,
        no,
        no,
        no,
      ],
      '/docs/workspace'
    ),
    row(
      'markdown-vault',
      { cn: '无损 Markdown 知识库桥接', en: 'Markdown vault bridge' },
      [
        cell('yes', 'MIT bridge', {
          cn: '双向同步 .md 文件夹、不向 .md 写入块 ID、保留原片段回写、文件夹权威锁与默认阻断的 CloudSafe frontmatter 门禁',
          en: 'Two-way .md folder sync without writing block IDs into files, span-preserving writeback, folder authority lock, and fail-closed CloudSafe frontmatter gate',
        }),
        cell('partial', 'Codec only', {
          cn: '仅支持单文档 Markdown 解析与序列化，无文件夹级桥接或 CloudSafe 门禁',
          en: 'Single-document Markdown parse/serialize only; no folder-level vault bridge or CloudSafe gate',
        }),
        cell('partial', 'Codec only', {
          cn: '仅支持客户端单文档 Markdown 导入导出',
          en: 'Client-side single-document Markdown import/export only',
        }),
        cell('partial', 'Codec only', {
          cn: '仅支持单文档 Markdown 转换器',
          en: 'Single-document Markdown transformers only',
        }),
        no,
        no,
        cell('partial', 'Codec only', {
          cn: '仅支持单文档 Markdown 输出与粘贴',
          en: 'Single-document Markdown output/paste only',
        }),
        no,
        no,
      ],
      '/docs/workspace#markdown-vault-bridge'
    ),
    row(
      'blob-store',
      { cn: '内容寻址大对象存储', en: 'Content-addressed blob store' },
      [
        cell('yes', 'MIT blobs', {
          cn: 'platejs/labs/workspace：以 blob:<sha256> 句柄将二进制内容存放在文档之外，提供 SHA-256 校验、远程回退、URL 缓存与未引用对象回收',
          en: 'platejs/labs/workspace keeps binaries outside the document behind blob:<sha256> handles with SHA-256 verification, remote fallback, a URL cache, and cleanup of unreferenced blobs',
        }),
        cell('partial', 'Upload hook', {
          cn: '通过上传回调插入外部 URL，无内容寻址对象存储或 CRDT 卸载',
          en: 'Upload callback / FileHandler inserts external URLs; no content-addressed blob store or CRDT offload',
        }),
        cell('partial', 'Upload hook', {
          cn: '通过自定义 uploadFile 回调返回 URL，无内容寻址对象存储',
          en: 'Custom uploadFile callback returning URLs; no content-addressed blob store',
        }),
        cell('partial', 'DIY'),
        cell('partial', 'DIY'),
        cell('partial', 'Upload hook'),
        cell('partial', 'Upload hook'),
        cell('partial', 'DIY'),
        cell('partial', 'In DOCX', {
          cn: '媒体嵌入在 .docx 包内，而非工作区内容寻址存储',
          en: 'Embeds media inside .docx packages rather than a workspace blob store',
        }),
      ],
      '/docs/upload#content-addressed-workspace-blobs'
    ),
  ],
};
