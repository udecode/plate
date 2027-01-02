import type { PageAgentAccessSettings, PageAgentGrant } from '../policy/access';
import type {
  WorkspaceAiActor,
  WorkspaceAiPageAgentAccessResponse,
} from '../runs/client';
import type { WorkspaceContextPage } from '../runs/context';

/** A page as the list of a workspace shows it. */
export type SessionPage = Readonly<{
  id: string;
  preview?: string | null;
  title?: string | null;
}>;

/** What the agent may do on each page of a session. */
export type SessionAccess = Readonly<{
  agentId: string;
  grants: readonly PageAgentGrant[];
  nowMs: number;
  settingsByPage: Record<string, PageAgentAccessSettings>;
  spaceId: string;
}>;

/** The pages that a person can mention, with the open one first and in full. */
export const toContextPages = (
  activePage: SessionPage,
  activeMarkdown: string,
  pages: readonly SessionPage[],
  spaceId: string
): WorkspaceContextPage[] =>
  [
    { ...activePage, preview: activeMarkdown },
    ...pages.filter(({ id }) => id !== activePage.id),
  ].map(({ id, preview, title }) => ({
    kind: 'document',
    markdown: preview ?? '',
    pageId: id,
    revision: 1,
    spaceId,
    title: title || 'Untitled',
    updatedAtMs: 0,
  }));

/**
 * The access of a session. A signed-in person gets what the server says, and an
 * owner keeps their own grant until the answer arrives. A demo has one grant.
 */
export const resolveSessionAccess = ({
  activePageId,
  actor,
  agentId,
  defaultSettingsForPage,
  demoGrant,
  isPage,
  live,
  liveAccess,
  nowMs,
  ownerGrant,
  pages,
  spaceId,
}: Readonly<{
  activePageId: string;
  actor: WorkspaceAiActor;
  agentId: string;
  defaultSettingsForPage: (pageId: string) => PageAgentAccessSettings;
  demoGrant: PageAgentGrant;
  isPage: boolean;
  live: boolean;
  liveAccess?: WorkspaceAiPageAgentAccessResponse | null;
  nowMs: number;
  ownerGrant: PageAgentGrant;
  pages: readonly WorkspaceContextPage[];
  spaceId: string;
}>): SessionAccess => {
  const settingsByPage = Object.fromEntries(
    pages.map(({ pageId }) => [pageId, defaultSettingsForPage(pageId)])
  );
  let grants: readonly PageAgentGrant[] = [demoGrant];
  if (live && liveAccess) {
    settingsByPage[activePageId] = { ...liveAccess.settings, spaceId };
    grants = liveAccess.grants.map((grant) => ({ ...grant, spaceId }));
  } else if (live) {
    grants = actor.role === 'owner' && isPage ? [ownerGrant] : [];
  }

  return { agentId, grants, nowMs, settingsByPage, spaceId };
};
