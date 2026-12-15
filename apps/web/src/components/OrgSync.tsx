import { Building2, Download, FileUp, RefreshCw } from "lucide-react";
import { type ChangeEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorBanner } from "@/components/ui/page";
import { Popconfirm } from "@/components/ui/popconfirm";
import { Tag } from "@/components/ui/tag";
import { Toast } from "@/components/ui/toast";
import { api, postJson } from "@/lib/api";

/*
 * 企业管理 · 组织架构：把部门同步成团队。来源是飞书通讯录（部署时配了飞书应用）或上传的文件。
 * 先预览改动，确认后再同步；飞书来源可以开每天自动同步。规则见服务端 org-sync.ts。
 */

interface Summary {
  departments: number;
  people: number;
  matched: number;
  created: number;
  renamed: number;
  moved: number;
  removed: number;
  membersChanged: number;
  membersAdded: number;
  membersRemoved: number;
  unmatchedTotal: number;
  noEmail: number;
  unmatched?: { name: string; email: string }[];
  error?: string;
}

interface Status {
  feishuConfigured: boolean;
  autoSync: boolean;
  syncedTeams: number;
  lastRun: { at: string; byName: string | null; source: string | null; result: Summary | null } | null;
}

interface Plan {
  created: { name: string }[];
  renamed: { from: string; to: string }[];
  moved: { name: string }[];
  removed: { name: string }[];
  membersChanged: number;
  membersAdded: number;
  membersRemoved: number;
  departments: number;
  people: number;
  matched: number;
  unmatched: { name: string; email: string }[];
  unmatchedTotal: number;
  noEmail: number;
}

type Source = { source: "feishu" } | { source: "file"; content: string; fileName: string };

const SOURCE_NAME = { feishu: "飞书通讯录", file: "文件导入" } as Record<string, string>;
const timeText = (iso: string) => new Date(iso).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" });

/** 示例文件：部门写完整路径，多个部门用分号隔开。 */
const SAMPLE_CSV = [
  "姓名,邮箱,部门",
  "张三,zhangsan@example.com,研发中心/前端组",
  "李四,lisi@example.com,研发中心/后端组",
  "王五,wangwu@example.com,研发中心/后端组;产品部",
].join("\n");

export function OrgSyncPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ source: Source; plan: Plan } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await api("/api/org-sync");
    if (res.ok) setStatus((await res.json()) as Status);
    else setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "加载失败。");
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const body = (source: Source) =>
    source.source === "file" ? { source: "file", content: source.content } : { source: "feishu" };

  async function runPreview(source: Source) {
    setError(null);
    setBusy(true);
    try {
      setPreview({ source, plan: await postJson<Plan>("/api/org-sync/preview", body(source)) });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!preview) return;
    setError(null);
    setBusy(true);
    try {
      await postJson("/api/org-sync/run", body(preview.source));
      setPreview(null);
      Toast.success("组织架构已同步");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      load();
    }
  }

  async function pickFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return setError("文件太大，最多 5 MB。");
    runPreview({ source: "file", content: await file.text(), fileName: file.name });
  }

  async function setAuto(autoSync: boolean) {
    setError(null);
    try {
      await postJson("/api/org-sync/settings", { autoSync });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function detach() {
    setError(null);
    try {
      const { teams } = await postJson<{ teams: number }>("/api/org-sync/detach", {});
      Toast.success(`已停用同步，${teams} 个团队变成手动团队`);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function downloadSample() {
    const url = URL.createObjectURL(new Blob([`﻿${SAMPLE_CSV}`], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "组织架构示例.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!status) return error ? <ErrorBanner>{error}</ErrorBanner> : <p className="text-fg-subtle text-sm">加载中…</p>;
  const last = status.lastRun;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-fg-muted text-sm">
        把企业的部门同步成团队，部门里的人按邮箱对上 Flowen 账号成为团队成员。同步来的团队名称、上级和成员跟着部门走，
        不能手动改；说明、团队管理员和可用空间可以在「团队」里照常设置。
      </p>
      {error && <ErrorBanner>{error}</ErrorBanner>}

      <Card aria-label="同步状态">
        <CardHeader>
          <CardTitle>同步状态</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <dl className="grid grid-cols-[6rem_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-fg-subtle">同步来的团队</dt>
            <dd>{status.syncedTeams} 个</dd>
            <dt className="text-fg-subtle">上次同步</dt>
            <dd>
              {last ? (
                <span>
                  {timeText(last.at)} · {SOURCE_NAME[last.source ?? ""] ?? "—"} · {last.byName ?? "自动同步"}
                </span>
              ) : (
                <span className="text-fg-subtle">还没有同步过</span>
              )}
            </dd>
            {last?.result && (
              <>
                <dt className="text-fg-subtle">结果</dt>
                <dd>
                  {last.result.error ? (
                    <span className="text-danger-600">同步失败：{last.result.error}</span>
                  ) : (
                    <LastResult result={last.result} />
                  )}
                </dd>
              </>
            )}
          </dl>
          {last?.result?.unmatched && last.result.unmatched.length > 0 && <Unmatched result={last.result} />}
        </CardContent>
      </Card>

      {preview && (
        <PreviewCard
          title={`预览：${preview.source.source === "file" ? `导入「${preview.source.fileName}」` : "从飞书通讯录同步"}`}
          plan={preview.plan}
          busy={busy}
          onConfirm={confirm}
          onCancel={() => setPreview(null)}
        />
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Card aria-label="飞书通讯录">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Building2 className="size-4 text-fg-subtle" />
              飞书通讯录
              {status.feishuConfigured ? <Tag tone="success">已配置</Tag> : <Tag>未配置</Tag>}
            </CardTitle>
            <CardDescription>
              {status.feishuConfigured
                ? "读取飞书自建应用通讯录权限范围内的部门和人员。"
                : "部署时在 deploy/.env 里填 FEISHU_APP_ID 和 FEISHU_APP_SECRET（飞书自建应用，开通读取通讯录的部门、用户基本信息和邮箱权限），重启后就能从这里同步。"}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Checkbox
              checked={status.autoSync}
              disabled={!status.feishuConfigured}
              onChange={(e) => setAuto(e.target.checked)}
            >
              每天自动同步一次
            </Checkbox>
            <Button
              variant="outline"
              className="self-start"
              disabled={!status.feishuConfigured || busy}
              onClick={() => runPreview({ source: "feishu" })}
            >
              <RefreshCw />
              预览同步
            </Button>
          </CardContent>
        </Card>

        <Card aria-label="从文件导入">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileUp className="size-4 text-fg-subtle" />
              从文件导入
            </CardTitle>
            <CardDescription>
              CSV 三列：姓名、邮箱、部门。部门写完整路径，用 / 分级；一个人在多个部门用 ; 分开。也可以上传 JSON。
            </CardDescription>
          </CardHeader>
          <CardContent className="flex items-center gap-2">
            <input
              ref={fileInput}
              type="file"
              accept=".csv,.txt,.json,text/csv,application/json"
              className="hidden"
              aria-label="组织架构文件"
              onChange={pickFile}
            />
            <Button variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>
              <FileUp />
              选择文件
            </Button>
            <Button variant="ghost" onClick={downloadSample}>
              <Download />
              下载示例
            </Button>
          </CardContent>
        </Card>
      </div>

      {status.syncedTeams > 0 && (
        <Card aria-label="停用同步">
          <CardHeader>
            <CardTitle>停用同步</CardTitle>
            <CardDescription>
              同步来的团队会变成手动团队，之后可以手动改名、调整上级和成员；自动同步会关闭。以后再同步时还会认回这些团队。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Popconfirm
              title="停用组织架构同步？"
              content={`${status.syncedTeams} 个同步来的团队会变成手动团队。`}
              okText="停用"
              okType="danger"
              onConfirm={detach}
            >
              <Button variant="outline" className="text-danger-600">
                停用同步
              </Button>
            </Popconfirm>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function LastResult({ result }: { result: Summary }) {
  const parts = [
    `${result.departments} 个部门`,
    `${result.matched} 人对上账号`,
    result.created && `新建 ${result.created} 个团队`,
    result.renamed && `改名 ${result.renamed} 个`,
    result.moved && `调整上级 ${result.moved} 个`,
    result.removed && `移除 ${result.removed} 个`,
    result.membersChanged && `${result.membersChanged} 个团队成员有变化`,
  ].filter(Boolean);
  return <span>{parts.join("，")}</span>;
}

function Unmatched({ result }: { result: { unmatched?: { name: string; email: string }[]; unmatchedTotal: number } }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-fg-muted">
        {result.unmatchedTotal} 人还没注册 Flowen，注册后下次同步会加进团队
      </summary>
      <ul aria-label="还没注册的人" className="mt-2 flex max-h-48 flex-col overflow-y-auto">
        {(result.unmatched ?? []).map((p) => (
          <li key={p.email} className="flex h-8 items-center gap-3">
            <span className="w-28 truncate">{p.name || "—"}</span>
            <span className="truncate text-fg-subtle">{p.email}</span>
          </li>
        ))}
        {result.unmatchedTotal > (result.unmatched?.length ?? 0) && (
          <li className="text-fg-subtle">还有 {result.unmatchedTotal - (result.unmatched?.length ?? 0)} 人没列出</li>
        )}
      </ul>
    </details>
  );
}

const names = (items: { name: string }[]) =>
  items
    .slice(0, 6)
    .map((i) => i.name)
    .join("、") + (items.length > 6 ? ` 等 ${items.length} 个` : "");

function PreviewCard({
  title,
  plan,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  plan: Plan;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const nothing =
    !plan.created.length && !plan.renamed.length && !plan.moved.length && !plan.removed.length && !plan.membersChanged;
  const rows: [string, ReactNode, boolean?][] = [
    ["读到", `${plan.departments} 个部门，${plan.people} 人，其中 ${plan.matched} 人对上了 Flowen 账号`],
    ["新建团队", plan.created.length ? `${plan.created.length} 个：${names(plan.created)}` : "无"],
    [
      "改名",
      plan.renamed.length
        ? plan.renamed
            .slice(0, 4)
            .map((r) => `${r.from} → ${r.to}`)
            .join("、")
        : "无",
    ],
    ["调整上级", plan.moved.length ? `${plan.moved.length} 个：${names(plan.moved)}` : "无"],
    [
      "移除团队",
      plan.removed.length ? `${plan.removed.length} 个：${names(plan.removed)}` : "无",
      plan.removed.length > 0,
    ],
    [
      "成员变化",
      plan.membersChanged
        ? `${plan.membersChanged} 个团队，加入 ${plan.membersAdded} 人次，移出 ${plan.membersRemoved} 人次`
        : "无",
    ],
  ];
  return (
    <Card aria-label="同步预览" className="border-accent">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{nothing ? "和现在一样，没有要改的。" : "确认后按下面的改动更新团队。"}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <dl className="grid grid-cols-[6rem_1fr] gap-x-4 gap-y-2 text-sm">
          {rows.map(([label, value, danger]) => (
            <div key={label} className="contents">
              <dt className="text-fg-subtle">{label}</dt>
              <dd className={danger ? "text-danger-600" : undefined}>{value}</dd>
            </div>
          ))}
        </dl>
        {plan.unmatchedTotal > 0 && <Unmatched result={plan} />}
        {plan.noEmail > 0 && <p className="text-fg-subtle text-sm">{plan.noEmail} 人没有邮箱，无法对上账号。</p>}
        <div className="flex gap-2">
          <Button disabled={busy} onClick={onConfirm}>
            确认同步
          </Button>
          <Button variant="outline" onClick={onCancel}>
            取消
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
