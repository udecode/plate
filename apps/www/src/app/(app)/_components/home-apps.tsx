import type { TemplateAppId } from '@/lib/template-demos';
import { cn } from '@/lib/utils';

export { HomeAppIcon, HomeAppMark } from './home-app-icons';

export type HomeLocale = 'cn' | 'en';

export type HomeStarterId =
  | 'basic'
  | 'comment'
  | 'docs'
  | 'markdown'
  | 'paged'
  | 'prompt';

export type HomeAppId =
  | HomeStarterId
  | TemplateAppId
  | 'overview'
  | 'playground';

type Localized = Record<HomeLocale, string>;

export type HomeApp = Readonly<{
  /** The tile caption. Short enough for the narrowest bento tile. */
  brief: Localized;
  id: HomeAppId;
  label: Localized;
  value: Localized;
}>;

export type HomeStarter = HomeApp &
  Readonly<{ id: HomeStarterId; registry: string }>;

export const HOME_OVERVIEW: HomeApp = {
  brief: { cn: '全部应用', en: 'Every app' },
  id: 'overview',
  label: { cn: '概览', en: 'Overview' },
  value: {
    cn: '六个免费 MIT 起步编辑器，三个 Pro 应用',
    en: 'Six free MIT starters. Three Pro apps.',
  },
};

export const HOME_STARTERS: readonly HomeStarter[] = [
  {
    brief: {
      cn: '协作、修订建议、评论与 AI',
      en: 'Presence, tracked suggestions, comments, and Ask AI',
    },
    id: 'docs',
    label: { cn: '文档', en: 'Docs' },
    registry: 'editor-ai',
    value: {
      cn: '协作、修订建议、评论与 AI',
      en: 'Presence, tracked suggestions, comments, and Ask AI',
    },
  },
  {
    brief: { cn: '分页、标尺与 DOCX', en: 'Pages, ruler, DOCX export' },
    id: 'paged',
    label: { cn: '分页', en: 'Paged' },
    registry: 'editor-paged',
    value: {
      cn: 'A4 / Letter 分页、标尺与 DOCX 导出',
      en: 'Letter and A4 pages, ruler, DOCX export',
    },
  },
  {
    brief: {
      cn: '@ 上下文、$ 技能与引用',
      en: '@ context, $ skills, quoted cites',
    },
    id: 'prompt',
    label: { cn: 'Prompt', en: 'Prompt' },
    registry: 'editor-prompt',
    value: {
      cn: 'AI 输入框：@ 上下文、$ 技能与引用',
      en: 'AI composer with @ context, $ skills, and cites',
    },
  },
  {
    brief: { cn: '无损 .md 源码', en: 'Lossless .md round-trip' },
    id: 'markdown',
    label: { cn: 'Markdown', en: 'Markdown' },
    registry: 'editor-markdown',
    value: {
      cn: '无损富文本与 .md 源码',
      en: 'Lossless rich text and .md source',
    },
  },
  {
    brief: { cn: '线程、@提及与附件', en: 'Reply threads' },
    id: 'comment',
    label: { cn: '评论', en: 'Comment' },
    registry: 'editor-comment',
    value: {
      cn: '支持 @提及 与附件的评论线程',
      en: 'Threaded replies, @mentions, attachments',
    },
  },
  {
    brief: { cn: '表单与 CMS 字段', en: 'Forms and CMS field' },
    id: 'basic',
    label: { cn: '基础', en: 'Basic' },
    registry: 'editor-basic',
    value: {
      cn: '表单与 CMS 用的轻量富文本字段',
      en: 'A rich text field for forms and CMS',
    },
  },
];

export const HOME_PRO_APPS: ReadonlyArray<
  HomeApp & Readonly<{ id: TemplateAppId }>
> = [
  {
    brief: { cn: 'AI 工作区', en: 'AI workspace' },
    id: 'space',
    label: { cn: 'Space', en: 'Space' },
    value: {
      cn: '网页端协作 AI 工作区：嵌套页面、数据库与实时同步',
      en: 'Collaborative AI web workspace with nested pages, databases, and real-time sync',
    },
  },
  {
    brief: { cn: '修订与 DOCX 往返', en: 'Redlines, DOCX' },
    id: 'paper',
    label: { cn: 'Paper', en: 'Paper' },
    value: {
      cn: '分页修订、DOCX 往返与 PDF 导出',
      en: 'Paginated redlines, DOCX round-trip, PDF export',
    },
  },
  {
    brief: { cn: 'Live Blocks 与 MCP Apps', en: 'Live Blocks' },
    id: 'agent',
    label: { cn: 'Agent', en: 'Agent' },
    value: {
      cn: '智能体工作区：实时产物、Live Blocks 与 MCP Apps',
      en: 'Agent workspace: live artifacts, Live Blocks, MCP Apps',
    },
  },
];

export const HOME_PLAYGROUND: HomeApp = {
  brief: { cn: '完整套件', en: 'The full kit' },
  id: 'playground',
  label: { cn: '演示', en: 'Playground' },
  value: { cn: '完整的 AI 编辑器套件', en: 'The full AI editor kit' },
};

const ALL_APPS: readonly HomeApp[] = [
  HOME_OVERVIEW,
  ...HOME_STARTERS,
  ...HOME_PRO_APPS,
  HOME_PLAYGROUND,
];

export const getHomeApp = (id: HomeAppId): HomeApp =>
  ALL_APPS.find((app) => app.id === id) ?? HOME_OVERVIEW;

export const isHomeAppId = (value: string | null): value is HomeAppId =>
  ALL_APPS.some((app) => app.id === value);

export const isHomeProApp = (id: HomeAppId): id is TemplateAppId =>
  HOME_PRO_APPS.some((app) => app.id === id);

/**
 * One viewport budget for the framed stage, so the dock sits at the same
 * height below every open app with a 16px desktop gap above it. Subtracting
 * `--home-stage-footer` from both the floor and the viewport budget keeps
 * starters with a Pro bridge aligned with starters without one on compact
 * laptops (1280x760) as well as standard desktop (1280x900).
 */
export const HOME_BENTO_HEIGHT =
  'lg:h-[clamp(31.25rem,calc(100dvh-var(--header-height)-14.5rem),58rem)]';
export const HOME_STAGE_BODY_HEIGHT =
  'h-[clamp(23rem,calc(100dvh-var(--header-height)-var(--home-stage-footer,0px)-17.25rem-env(safe-area-inset-bottom,0px)),38rem)] md:h-[max(27.25rem_-_var(--home-stage-footer,0px),100dvh_-_var(--header-height)_-_var(--home-stage-footer,0px)_-_17.25rem)]';

/** Compact Pro pill shared across overview cards, dock, stage bar, and bridges. */
export function HomeProBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-4 shrink-0 items-center rounded-[5px] border border-border/80 bg-background px-1.5 text-[10px] leading-none font-medium tracking-tight text-muted-foreground',
        className
      )}
      data-slot="home-pro-badge"
    >
      Pro
    </span>
  );
}

export const HOME_MAYA_COLOR = '#7C3AED';

/** Who is in the document, for the tile header and the stage bar. */
export function HomeDocsPresenceStack({ label }: { label: string }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
      data-slot="home-presence-stack"
    >
      <span className="flex -space-x-0.5">
        <span
          className="flex size-5 items-center justify-center rounded-full text-xs font-semibold text-white ring-2 ring-card"
          style={{ backgroundColor: HOME_MAYA_COLOR }}
        >
          M
        </span>
        <span className="flex size-5 items-center justify-center rounded-full bg-foreground text-xs font-semibold text-background ring-2 ring-card">
          Y
        </span>
      </span>
      <span className="size-1.5 rounded-full bg-emerald-500" />
      {label}
    </span>
  );
}
