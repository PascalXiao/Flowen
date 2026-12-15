import { mutators, queries, SPACE_ROLE_LABEL, type SpaceRole, spaceRoles } from "@fp/sync";
import type { QueryResultType } from "@rocicorp/zero";
import { useQuery, useZero } from "@rocicorp/zero/react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useActiveSpace } from "@/components/AppShell";
import { AuditLog } from "@/components/AuditLog";
import { BusinessLinesCard } from "@/components/BusinessLinesCard";
import { CalendarCard } from "@/components/CalendarCard";
import { HandoverCard } from "@/components/HandoverCard";
import { LinkRulesCard } from "@/components/LinkRulesCard";
import { RecycleBinCard } from "@/components/RecycleBinCard";
import { SpaceInfoCard } from "@/components/SpaceInfoCard";
import { JoinApproversCard, JoinRequestsCard, useCanDecideJoin } from "@/components/SpaceJoin";
import { DeleteSpaceCard } from "@/components/SpaceTrash";
import { UserGroupsCard } from "@/components/UserGroupsCard";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { PageBody, PageHeader } from "@/components/ui/page";
import { Tabs } from "@/components/ui/tabs";
import { Tag } from "@/components/ui/tag";
import { WebhooksCard } from "@/components/WebhooksCard";
import { env } from "@/lib/env";
import { foreignTypes } from "@/lib/relations";
import { cn, newId } from "@/lib/utils";
import { AutomationsPanel } from "@/pages/AutomationsPage";
import { ImportDemo } from "@/pages/SpacePage";

const NO_CALENDAR = { holidays: [], extraWorkdays: [] };

type Space = NonNullable<QueryResultType<ReturnType<typeof queries.spaces.byId>>>;

/** 空间配置的页签。 */
const SETTING_TABS = [
  ["basicInfo", "空间信息"],
  ["workObjectSetting", "工作项"],
  ["permission", "权限"],
  ["spaceLink", "空间关联"],
  ["automation", "自动化"],
  ["recycleBin", "回收站"],
  ["auditLog", "操作记录"],
] as const;
type SettingTab = (typeof SETTING_TABS)[number][0];

/**
 * 空间配置：空间信息（业务线、工作日历）、工作项（类型卡片，点进去是全屏配置页）、权限（成员、用户组）、
 * 空间关联（关联工作项之间的联动规则）、自动化（规则和 Webhook）、回收站（删除的工作项）、
 * 操作记录（这个空间的审计日志，管理员可见）。只有管理员能改，成员只读。
 */
export function SpaceSettingsPage() {
  const { spaceId, tab: rawTab } = useParams({ from: "/app/spaces/$spaceId/setting/$tab" });
  const navigate = useNavigate();
  const zero = useZero();
  const [space, result] = useQuery(queries.spaces.byId({ id: spaceId }));
  useActiveSpace(spaceId);
  const tab: SettingTab = SETTING_TABS.some(([k]) => k === rawTab) ? (rawTab as SettingTab) : "basicInfo";
  const canDecideJoin = useCanDecideJoin(space);

  if (!space)
    return (
      <p className="p-6 text-sm text-fg-subtle">{result.type === "complete" ? "空间不存在或没有权限。" : "加载中…"}</p>
    );
  const isAdmin = space.members.some((m) => m.userId === zero.userID && m.role === "admin");

  return (
    <>
      <PageHeader
        title="空间配置"
        tabs={
          <Tabs
            label="空间配置"
            value={tab}
            onChange={(next) => navigate({ to: "/spaces/$spaceId/setting/$tab", params: { spaceId, tab: next } })}
            items={SETTING_TABS}
          />
        }
      />
      <PageBody className={tab === "workObjectSetting" || tab === "auditLog" ? "max-w-6xl" : "max-w-4xl"}>
        {tab === "basicInfo" && (
          <>
            <SpaceInfoCard space={space} canManage={isAdmin} />
            <JoinApproversCard space={space} canManage={isAdmin} />
            <BusinessLinesCard
              key={JSON.stringify(space.businessLines)}
              spaceId={spaceId}
              lines={space.businessLines}
              members={space.members.map((m) => ({ userId: m.userId, name: m.user?.name ?? m.userId }))}
              canManage={isAdmin}
            />
            <CalendarCard spaceId={spaceId} calendar={space.calendar ?? NO_CALENDAR} canManage={isAdmin} />
            {isAdmin && !space.deletedAt && <DeleteSpaceCard space={space} />}
          </>
        )}
        {tab === "workObjectSetting" && <TypesCard space={space} canManage={isAdmin} />}
        {tab === "permission" && (
          <>
            {canDecideJoin && !space.deletedAt && <JoinRequestsCard space={space} />}
            <MembersCard space={space} canManage={isAdmin} />
            <UserGroupsCard
              spaceId={spaceId}
              groups={space.userGroups}
              members={space.members.map((m) => ({ userId: m.userId, name: m.user?.name ?? m.userId }))}
              canManage={isAdmin}
            />
            {isAdmin && (
              <HandoverCard
                spaceId={spaceId}
                members={space.members.map((m) => ({ userId: m.userId, name: m.user?.name ?? m.userId, role: m.role }))}
                types={space.workItemTypes}
              />
            )}
          </>
        )}
        {tab === "spaceLink" && (
          <LinkRulesCard
            spaceId={space.id}
            types={[...space.workItemTypes, ...foreignTypes(space)]}
            rules={space.linkRules}
            canManage={isAdmin}
          />
        )}
        {tab === "automation" && (
          <>
            <AutomationsPanel spaceId={spaceId} />
            {isAdmin && <WebhooksCard spaceId={spaceId} />}
          </>
        )}
        {tab === "recycleBin" && <RecycleBinCard spaceId={spaceId} isAdmin={isAdmin} />}
        {tab === "auditLog" &&
          (isAdmin ? (
            <AuditLog
              spaceId={spaceId}
              people={space.members.map((m) => ({ id: m.userId, name: m.user?.name ?? m.userId }))}
            />
          ) : (
            <p className="text-fg-subtle text-sm">只有空间管理员可以查看操作记录。</p>
          ))}
      </PageBody>
    </>
  );
}

function MembersCard({ space, canManage }: { space: Space; canManage: boolean }) {
  const zero = useZero();
  const [error, setError] = useState<string | null>(null);

  async function run(request: Parameters<typeof zero.mutate>[0]) {
    setError(null);
    const { client, server } = zero.mutate(request);
    for (const outcome of [await client, await server])
      if (outcome.type === "error") return setError(outcome.error.message);
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const email = String(data.get("email") ?? "").trim();
    const role = String(data.get("role") ?? "member");
    if (!email) return;
    setError(null);
    // 先清空输入框，接着就能填下一个；没加成再把邮箱放回去
    const input = form.elements.namedItem("email") as HTMLInputElement;
    input.value = "";
    const res = await fetch(`${env.apiUrl}/api/spaces/${space.id}/members`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, role }),
    });
    if (res.ok) return;
    if (!input.value) input.value = email;
    setError(((await res.json()) as { error: string }).error);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>成员</CardTitle>
        <CardDescription>管理员可以修改配置和管理成员；成员可以新建、处理工作项；访客只能查看和评论。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ul aria-label="成员列表" className="flex flex-col divide-y divide-line-subtle">
          {space.members.map((m) => {
            const name = m.user?.name ?? m.userId;
            return (
              <li key={m.userId} className="flex h-11 items-center gap-3">
                <Avatar id={m.userId} name={name} size={28} />
                <span className="flex flex-col leading-tight">
                  <span>{name}</span>
                  {m.user?.email && <span className="text-xs text-fg-subtle">{m.user.email}</span>}
                </span>
                {canManage ? (
                  <span className="ml-auto flex items-center gap-2">
                    <Select
                      aria-label={`${name}的空间角色`}
                      value={m.role ?? "member"}
                      onChange={(e) =>
                        run(
                          mutators.space.setMemberRole({
                            spaceId: space.id,
                            userId: m.userId,
                            role: e.target.value as SpaceRole,
                          }),
                        )
                      }
                      className="w-24"
                    >
                      {spaceRoles.map((r) => (
                        <option key={r} value={r}>
                          {SPACE_ROLE_LABEL[r]}
                        </option>
                      ))}
                    </Select>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`移除${name}`}
                      onClick={() => run(mutators.space.removeMember({ spaceId: space.id, userId: m.userId }))}
                    >
                      移除
                    </Button>
                  </span>
                ) : (
                  <Tag tone={m.role === "admin" ? "brand" : "neutral"} className="ml-auto">
                    {SPACE_ROLE_LABEL[m.role ?? "member"]}
                  </Tag>
                )}
              </li>
            );
          })}
        </ul>
        {canManage && (
          <form className="flex items-center gap-2" onSubmit={add}>
            <Input
              name="email"
              type="email"
              aria-label="按邮箱添加成员"
              placeholder="按邮箱添加成员（对方注册时用的邮箱）"
              className="flex-1"
            />
            <Select name="role" aria-label="新成员的空间角色" defaultValue="member" className="w-24">
              {spaceRoles.map((r) => (
                <option key={r} value={r}>
                  {SPACE_ROLE_LABEL[r]}
                </option>
              ))}
            </Select>
            <Button type="submit" variant="outline">
              添加
            </Button>
          </form>
        )}
        {error && <p className="text-sm text-danger-600">{error}</p>}
      </CardContent>
    </Card>
  );
}

/** 空间里的工作项：卡片列表，点进去是全屏的配置页。管理员可以新建工作项类型、导入示例流程。 */
function TypesCard({ space, canManage }: { space: Space; canManage: boolean }) {
  const zero = useZero();
  const [error, setError] = useState<string | null>(null);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name") ?? "").trim();
    if (!name) return;
    const flowMode = data.get("flowMode") === "state" ? "state" : "node";
    setError(null);
    const result = await zero.mutate(
      mutators.workItemType.create({ id: newId(), spaceId: space.id, key: name, name, flowMode }),
    ).client;
    if (result.type === "error") return setError(result.error.message);
    form.reset();
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <div className="flex-1">
            <CardTitle>工作项</CardTitle>
            <CardDescription>配置工作项的详情、表单、流程和角色。</CardDescription>
          </div>
          <Button variant="outline" asChild>
            <Link to="/spaces/$spaceId/setting/advanced" params={{ spaceId: space.id }}>
              高级设置
            </Link>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {space.workItemTypes.length > 0 ? (
          (
            [
              ["工作项类型", space.workItemTypes.filter((t) => !t.settings?.disabled)],
              ["已停用的工作项", space.workItemTypes.filter((t) => t.settings?.disabled)],
            ] as const
          ).map(([label, types]) =>
            types.length === 0 ? null : (
              <div key={label} className="flex flex-col gap-2">
                {label !== "工作项类型" && <h3 className="font-medium text-fg-muted text-xs">{label}</h3>}
                <ul aria-label={label} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {types.map((t) => {
                    const published = t.flowTemplates.filter((f) => f.currentVersionId).length;
                    return (
                      <li key={t.id}>
                        <Link
                          to="/spaces/$spaceId/setting/workObject/$typeKey"
                          params={{ spaceId: space.id, typeKey: t.key }}
                          className="flex h-16 items-center gap-3 rounded-lg border border-line-subtle px-3 hover:border-accent hover:bg-hover/50"
                        >
                          <span
                            aria-hidden
                            className={cn(
                              "flex size-8 shrink-0 items-center justify-center rounded-md text-sm font-medium",
                              t.settings?.disabled ? "bg-pressed text-fg-muted" : "bg-brand-500 text-white",
                            )}
                          >
                            {t.name.slice(0, 1)}
                          </span>
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate font-medium">{t.name}</span>
                            <span className="truncate text-xs text-fg-subtle">
                              {t.flowMode === "state" ? "状态流" : "节点流"} · {t.roles.length} 个角色 ·{" "}
                              {t.fields.length} 个字段 · {published} 个已发布流程
                            </span>
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ),
          )
        ) : (
          <div className="flex flex-col items-start gap-2 text-sm text-fg-muted">
            还没有工作项。
            {canManage && <ImportDemo spaceId={space.id} />}
          </div>
        )}
        {canManage && (
          <form className="flex items-center gap-2" onSubmit={add}>
            <Input
              name="name"
              aria-label="新类型名称"
              placeholder="新工作项名称，例如：缺陷、需求"
              className="flex-1"
            />
            <Select name="flowMode" aria-label="流程方式" defaultValue="node" className="w-44">
              <option value="node">节点流（多角色协作）</option>
              <option value="state">状态流（缺陷、工单）</option>
            </Select>
            <Button type="submit" variant="outline">
              新建类型
            </Button>
          </form>
        )}
        {error && <p className="text-sm text-danger-600">{error}</p>}
      </CardContent>
    </Card>
  );
}
