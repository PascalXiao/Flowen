import { createRootRoute, createRoute, createRouter, Navigate, Outlet } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { FlowDemo } from "@/flow-demo/FlowDemo";
import { authClient } from "@/lib/auth";
import { ZeroRoot } from "@/lib/zero";
import { AdminPage } from "@/pages/AdminPage";
import { AdvancedConfigPage } from "@/pages/AdvancedConfigPage";
import { ApiTokensPage } from "@/pages/ApiTokensPage";
import { DashboardPage } from "@/pages/DashboardPage";
import { HomePage } from "@/pages/HomePage";
import { LoginPage } from "@/pages/LoginPage";
import { MetricsPage } from "@/pages/MetricsPage";
import { MyWorkPage } from "@/pages/MyWorkPage";
import { PanoramaPage } from "@/pages/PanoramaPage";
import { SchedulePage } from "@/pages/SchedulePage";
import { WorkItemHomePage } from "@/pages/SpacePage";
import { SpaceSettingsPage } from "@/pages/SpaceSettingsPage";
import { SpacesPage } from "@/pages/SpacesPage";
import { TeamsPage } from "@/pages/TeamsPage";
import { TemplateEditorPage } from "@/pages/TemplateEditorPage";
import { TemplatesPage } from "@/pages/TemplatesPage";
import { TYPE_MENU_TABS, type TypeMenuTab, TypePage } from "@/pages/TypePage";
import { ItemRedirect, WorkItemPage } from "@/pages/WorkItemPage";

const rootRoute = createRootRoute({ component: Outlet });

const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: "/login", component: LoginPage });

/** 不需要登录的引擎演示页：纯前端点着走 示例流程。 */
const demoRoute = createRoute({ getParentRoute: () => rootRoute, path: "/demo", component: FlowDemo });

/** 需要登录的部分：没登录跳到登录页；登录后挂上 Zero。 */
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: "app", component: AppLayout });

function AppLayout() {
  const { data: session, isPending } = authClient.useSession();
  if (isPending) return <p className="p-6 text-sm text-fg-subtle">加载中…</p>;
  if (!session) return <Navigate to="/login" />;
  return (
    <ZeroRoot userID={session.user.id}>
      <AppShell user={session.user}>
        <Outlet />
      </AppShell>
    </ZeroRoot>
  );
}

const spacesRoute = createRoute({ getParentRoute: () => appRoute, path: "/", component: SpacesPage });

/*
 * 空间里的页面按这样的结构：
 *   /spaces/:space/home                             空间主页（进空间时的默认页）
 *   /spaces/:space/overview                         仪表盘
 *   /spaces/:space/:type                            工作项主页（工作项列表 / 视图列表），?item= 在抽屉里打开一条
 *   /spaces/:space/:type/detail/:item               一条工作项的完整详情页
 *   /spaces/:space/setting/:tab                     空间配置（空间信息、工作项、权限、关联、自动化）
 *   /spaces/:space/setting/workObject/:type         某个工作项的配置（基本信息、字段、页面布局、流程、角色）
 *   /spaces/:space/setting/workObject/:type/workflow/:template  流程编辑器
 */
const spaceIndexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId",
  component: SpaceIndex,
});
function SpaceIndex() {
  const { spaceId } = spaceIndexRoute.useParams();
  return <Navigate to="/spaces/$spaceId/home" params={{ spaceId }} replace />;
}
const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/home",
  component: HomePage,
});
const dashboardRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/overview",
  component: DashboardPage,
});
const metricsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/metrics",
  component: MetricsPage,
});
const scheduleRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/schedule",
  component: SchedulePage,
});
const typeHomeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/$typeKey",
  component: WorkItemHomePage,
  // ?tab=views 看视图列表；?view= 套用一个视图；?item= 在右侧抽屉里打开一个工作项（?itemTab=comments 直接看评论）
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: "views"; view?: string; item?: string; itemTab?: "comments" } => ({
    ...(search.tab === "views" && { tab: "views" as const }),
    ...(typeof search.view === "string" && { view: search.view }),
    ...(typeof search.item === "string" && { item: search.item }),
    ...(search.itemTab === "comments" && { itemTab: "comments" as const }),
  }),
});
const itemRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/$typeKey/detail/$itemId",
  component: WorkItemPage,
});
const settingIndexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/setting",
  component: SettingIndex,
});
function SettingIndex() {
  const { spaceId } = settingIndexRoute.useParams();
  return <Navigate to="/spaces/$spaceId/setting/$tab" params={{ spaceId, tab: "basicInfo" }} replace />;
}
const settingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/setting/$tab",
  component: SpaceSettingsPage,
});
const advancedRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/setting/advanced",
  component: AdvancedConfigPage,
});
const typeSettingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/setting/workObject/$typeKey",
  component: TypePage,
  validateSearch: (search: Record<string, unknown>): { menuTab?: TypeMenuTab } => ({
    ...(typeof search.menuTab === "string" &&
      (TYPE_MENU_TABS as readonly string[]).includes(search.menuTab) && { menuTab: search.menuTab as TypeMenuTab }),
  }),
});
const templateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/spaces/$spaceId/setting/workObject/$typeKey/workflow/$templateId",
  component: TemplateEditorPage,
});
const myWorkRoute = createRoute({ getParentRoute: () => appRoute, path: "/my-work", component: MyWorkPage });
// ?types= 数据源（工作项类型 id 列表）；不带时是自己所在空间的全部类型
const panoramaRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/panorama",
  component: PanoramaPage,
  validateSearch: (search: Record<string, unknown>): { types?: string[] } =>
    Array.isArray(search.types) ? { types: search.types.filter((t): t is string => typeof t === "string") } : {},
});
const templatesRoute = createRoute({ getParentRoute: () => appRoute, path: "/templates", component: TemplatesPage });
const teamsRoute = createRoute({ getParentRoute: () => appRoute, path: "/teams", component: TeamsPage });
const adminIndexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin",
  component: () => <Navigate to="/admin/$tab" params={{ tab: "members" }} replace />,
});
/** 企业管理：/admin/members 成员和企业管理员，/admin/audit 审计日志。 */
const adminRoute = createRoute({ getParentRoute: () => appRoute, path: "/admin/$tab", component: AdminPage });
const apiTokensRoute = createRoute({ getParentRoute: () => appRoute, path: "/settings/api", component: ApiTokensPage });
/** 只知道工作项 id 的链接（通知、搜索、旧地址）：查到所属空间和类型后跳到详情页。 */
const itemByIdRoute = createRoute({ getParentRoute: () => appRoute, path: "/items/$itemId", component: ItemRedirect });

const routeTree = rootRoute.addChildren([
  loginRoute,
  demoRoute,
  appRoute.addChildren([
    spacesRoute,
    myWorkRoute,
    panoramaRoute,
    apiTokensRoute,
    templatesRoute,
    teamsRoute,
    adminIndexRoute,
    adminRoute,
    spaceIndexRoute,
    homeRoute,
    dashboardRoute,
    metricsRoute,
    scheduleRoute,
    settingIndexRoute,
    advancedRoute,
    settingRoute,
    typeSettingRoute,
    templateRoute,
    typeHomeRoute,
    itemRoute,
    itemByIdRoute,
  ]),
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
