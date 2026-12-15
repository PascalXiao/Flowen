import { mutators, type queries } from "@fp/sync";
import type { QueryResultType } from "@rocicorp/zero";
import { useZero } from "@rocicorp/zero/react";
import { Check, Clock, Lock, UserPlus, X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { PeoplePicker } from "@/components/PeoplePicker";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Textarea } from "@/components/ui/input";
import { EmptyState, ErrorBanner } from "@/components/ui/page";
import { Tag } from "@/components/ui/tag";
import { Toast } from "@/components/ui/toast";
import { api, postJson } from "@/lib/api";

/*
 * 申请加入空间的界面：
 * - 不是成员的人打开空间链接：申请页，填理由提交；已提交的显示等待审批，可以修改理由重新提交。
 * - 空间配置 → 空间信息 → 空间访问设置：管理员设置审批人。
 * - 空间配置 → 权限 → 加入申请：审批人和管理员同意或拒绝。
 */

type Space = NonNullable<QueryResultType<ReturnType<typeof queries.spaces.byId>>>;

interface JoinStatus {
  space: { id: string; name: string };
  member: boolean;
  canApply: boolean;
  request: { id: string; status: "pending" | "rejected"; reason: string; createdAt: string } | null;
}

const REASON_MAX = 500;
const timeText = (iso: string) => new Date(iso).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" });

/** 空间链接打开后，没有这个空间的权限时显示：空间不存在，或者申请加入。 */
export function SpaceUnavailable({ spaceId }: { spaceId: string }) {
  const [status, setStatus] = useState<JoinStatus | "missing" | null>(null);
  const load = useCallback(async () => {
    const res = await api(`/api/spaces/${spaceId}/join`);
    setStatus(res.ok ? ((await res.json()) as JoinStatus) : "missing");
  }, [spaceId]);
  useEffect(() => {
    load();
  }, [load]);

  if (status === null || (status !== "missing" && status.member))
    return <p className="p-6 text-sm text-fg-subtle">加载中…</p>;
  if (status === "missing")
    return <EmptyState className="py-24" title="空间不存在" description="空间可能已经被删除，或者链接不对。" />;
  return (
    <div className="flex flex-1 items-start justify-center px-6 py-16">
      <JoinForm status={status} onSent={load} />
    </div>
  );
}

function JoinForm({ status, onSent }: { status: JoinStatus; onSent: () => void }) {
  const { space, request, canApply } = status;
  const [editing, setEditing] = useState(request?.status !== "pending");
  const [reason, setReason] = useState(request?.status === "rejected" ? "" : (request?.reason ?? ""));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await postJson(`/api/spaces/${space.id}/join`, { reason });
      setEditing(false);
      onSent();
    } catch (e) {
      setError(e instanceof Error ? e.message : "提交失败。");
    } finally {
      setBusy(false);
    }
  }

  const pending = request?.status === "pending" && !editing;
  return (
    <section aria-label="申请加入空间" className="flex w-full max-w-[440px] flex-col gap-5">
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="flex size-11 items-center justify-center rounded-full bg-brand-50 text-accent">
          {pending ? (
            <Clock className="size-5" />
          ) : canApply ? (
            <UserPlus className="size-5" />
          ) : (
            <Lock className="size-5" />
          )}
        </span>
        <h1 className="font-semibold text-lg">{pending ? "已提交申请，等待审批" : `申请加入「${space.name}」`}</h1>
        <p className="text-fg-muted text-sm">
          {pending
            ? `审批人同意后你会以成员身份加入「${space.name}」，结果会通知你。`
            : canApply
              ? "你还不是这个空间的成员。说明一下为什么需要加入，审批人同意后就能看到空间里的内容。"
              : "你还不是这个空间的成员。这个空间没有设置审批人，请联系空间管理员把你加进来。"}
        </p>
      </div>
      {request?.status === "rejected" && editing && (
        <ErrorBanner>上次的申请（{timeText(request.createdAt)}）被拒绝了，可以补充理由后重新申请。</ErrorBanner>
      )}
      {pending && request && (
        <div className="flex flex-col gap-3 rounded-lg border border-line-subtle bg-raised p-4 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-fg-subtle">申请理由</span>
            <span className="text-fg-subtle text-xs">{timeText(request.createdAt)} 提交</span>
          </div>
          <p className="whitespace-pre-wrap">{request.reason}</p>
          <Button variant="outline" size="sm" className="self-start" onClick={() => setEditing(true)}>
            修改理由重新提交
          </Button>
        </div>
      )}
      {canApply && !pending && (
        <form className="flex flex-col gap-3" onSubmit={submit}>
          <Field label="申请理由" hint={`${reason.trim().length} / ${REASON_MAX}`}>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={REASON_MAX}
              rows={4}
              placeholder="例如：我负责这个项目的测试，需要跟进缺陷"
            />
          </Field>
          {error && <p className="text-sm text-danger-600">{error}</p>}
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || !reason.trim()}>
              提交申请
            </Button>
            {request?.status === "pending" && (
              <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
                取消
              </Button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

/** 空间信息页的「空间访问设置」：加入申请由谁审批。 */
export function JoinApproversCard({ space, canManage }: { space: Space; canManage: boolean }) {
  const zero = useZero();
  const [error, setError] = useState<string | null>(null);
  const names = new Map(space.members.map((m) => [m.userId, m.user?.name ?? m.userId]));
  const approvers = (space.joinApprovers ?? []).filter((id) => names.has(id));
  const people = space.members.map((m) => ({ id: m.userId, name: m.user?.name ?? m.userId, email: m.user?.email }));

  async function save(userIds: string[]) {
    setError(null);
    const { client, server } = zero.mutate(mutators.space.setJoinApprovers({ spaceId: space.id, userIds }));
    for (const outcome of [await client, await server])
      if (outcome.type === "error") return setError(outcome.error.message);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>空间访问设置</CardTitle>
        <CardDescription>
          不是成员的人打开空间链接时可以申请加入，由审批人同意或拒绝，同意后以「成员」角色加入。不设审批人时不能申请，只能由管理员添加。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-20 shrink-0 text-fg-muted text-sm">审批人</span>
          {approvers.length === 0 && <span className="text-fg-subtle text-sm">未设置，不能申请加入</span>}
          <ul aria-label="审批人" className="flex flex-wrap gap-2">
            {approvers.map((id) => (
              <li
                key={id}
                className="flex h-7 items-center gap-1.5 rounded-full border border-line-subtle bg-raised pr-1 pl-1 text-sm"
              >
                <Avatar id={id} name={names.get(id) ?? id} size={20} />
                <span className="pr-1">{names.get(id)}</span>
                {canManage && (
                  <button
                    type="button"
                    aria-label={`移除审批人${names.get(id)}`}
                    className="flex size-5 cursor-pointer items-center justify-center rounded-full text-fg-subtle hover:bg-hover hover:text-fg"
                    onClick={() => save(approvers.filter((a) => a !== id))}
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canManage && <PeoplePicker label="设置审批人" people={people} value={approvers} onChange={save} />}
        </div>
        {error && <p className="text-sm text-danger-600">{error}</p>}
      </CardContent>
    </Card>
  );
}

interface JoinRequestRow {
  id: string;
  userId: string;
  name: string;
  email: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
}

/** 权限页的「加入申请」：审批人和管理员看到，待处理的在上，最近处理过的在下。 */
export function JoinRequestsCard({ space }: { space: Space }) {
  const [rows, setRows] = useState<JoinRequestRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showHandled, setShowHandled] = useState(false);
  const load = useCallback(async () => {
    const res = await api(`/api/spaces/${space.id}/join-requests`);
    setRows(res.ok ? ((await res.json()) as JoinRequestRow[]) : []);
  }, [space.id]);
  useEffect(() => {
    load();
  }, [load]);

  async function decide(row: JoinRequestRow, approve: boolean) {
    setBusy(row.id);
    try {
      await postJson(`/api/space-join-requests/${row.id}/${approve ? "approve" : "reject"}`, {});
      Toast.success(approve ? `${row.name} 加入了空间。` : `已拒绝 ${row.name} 的申请。`);
    } catch (e) {
      Toast.error(e instanceof Error ? e.message : "操作失败。");
    } finally {
      setBusy(null);
      load();
    }
  }

  const pending = rows?.filter((r) => r.status === "pending") ?? [];
  const handled = rows?.filter((r) => r.status !== "pending") ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          加入申请
          {pending.length > 0 && <Tag tone="brand">{pending.length} 条待处理</Tag>}
        </CardTitle>
        <CardDescription>同意后申请人以「成员」角色加入，之后可以在下面的成员列表里调整角色。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {rows === null ? (
          <p className="text-fg-subtle text-sm">加载中…</p>
        ) : pending.length === 0 ? (
          <p className="text-fg-subtle text-sm">没有待处理的申请。</p>
        ) : (
          <ul aria-label="待处理的加入申请" className="flex flex-col divide-y divide-line-subtle">
            {pending.map((r) => (
              <li key={r.id} className="flex items-start gap-3 py-3">
                <Avatar id={r.userId} name={r.name} size={28} />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-baseline gap-2">
                    <span className="font-medium">{r.name}</span>
                    <span className="truncate text-fg-subtle text-xs">{r.email}</span>
                    <span className="ml-auto shrink-0 text-fg-subtle text-xs">{timeText(r.createdAt)}</span>
                  </div>
                  <p className="whitespace-pre-wrap text-fg-muted text-sm">{r.reason}</p>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button
                    size="sm"
                    disabled={busy === r.id}
                    onClick={() => decide(r, true)}
                    aria-label={`同意${r.name}`}
                  >
                    <Check />
                    同意
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === r.id}
                    onClick={() => decide(r, false)}
                    aria-label={`拒绝${r.name}`}
                  >
                    拒绝
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {handled.length > 0 && (
          <div className="flex flex-col gap-1 border-line-subtle border-t pt-2">
            <button
              type="button"
              className="cursor-pointer self-start text-fg-muted text-xs hover:text-fg"
              onClick={() => setShowHandled((v) => !v)}
            >
              {showHandled ? "收起最近处理的" : `最近处理的 ${handled.length} 条`}
            </button>
            {showHandled && (
              <ul aria-label="最近处理的加入申请" className="flex flex-col">
                {handled.map((r) => (
                  <li key={r.id} className="flex h-9 items-center gap-2 text-sm">
                    <Avatar id={r.userId} name={r.name} size={20} />
                    <span>{r.name}</span>
                    <Tag tone={r.status === "approved" ? "success" : "neutral"}>
                      {r.status === "approved" ? "已同意" : "已拒绝"}
                    </Tag>
                    <span className="ml-auto text-fg-subtle text-xs">
                      {r.decidedBy ?? "—"} · {r.decidedAt ? timeText(r.decidedAt) : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** 当前用户能不能处理这个空间的加入申请：管理员或审批人。 */
export function useCanDecideJoin(space: Space | undefined) {
  const zero = useZero();
  if (!space) return false;
  const me = space.members.find((m) => m.userId === zero.userID);
  return !!me && (me.role === "admin" || (space.joinApprovers ?? []).includes(me.userId));
}
