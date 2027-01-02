import type { DocumentJSON } from '../../core';
import type { WorkspaceTransport } from '../types';
import type { WorkspaceGrant } from './acl';
import type { WorkspaceAuthRequest, WorkspaceSyncServer } from './types';

/** Creates an in-process `WorkspaceTransport` wired directly to a `WorkspaceSyncServer`. */
export function loopbackWorkspaceTransport<TEditor = unknown>(
  server: WorkspaceSyncServer<TEditor>,
  request: WorkspaceAuthRequest & { readonly grant?: WorkspaceGrant } = {
    actor: 'local',
  }
): WorkspaceTransport {
  return {
    close: () => {},
    connect: (handlers) => {
      const peer = server.connect(request, handlers);
      return {
        close: () => {
          peer.close();
        },
        send: (message) => {
          void peer.send(message);
        },
      };
    },
    fetchDoc: async (docId) => {
      if (request.grant) {
        const entry = await server.getDocument(docId, request.grant);
        return entry?.document ?? null;
      }
      let result: DocumentJSON | null = null;
      const reqId = `loopback_fetch_${docId}_${Date.now()}`;
      const peer = server.connect(request, {
        onClose: () => {},
        onMessage: (msg) => {
          if (msg.type === 'doc-snapshot' && msg.requestId === reqId) {
            result = (msg.document as DocumentJSON | undefined) ?? null;
          }
        },
      });
      try {
        await peer.send({ docId, requestId: reqId, type: 'doc-open' });
      } finally {
        peer.close();
      }
      return result;
    },
  };
}
