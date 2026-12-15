import { queries, SPACE_TRASH_DAYS, spacePurgeAt } from "@fp/sync";
import { useQuery, useZero } from "@rocicorp/zero/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Trash2, Undo2 } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { EmptyState, ErrorBanner, Section } from "@/components/ui/page";
import { Popconfirm } from "@/components/ui/popconfirm";
import { Toast } from "@/components/ui/toast";
import { api, postJson } from "@/lib/api";

/*
 * 删除空间和空间回收站的界面：
 * - 空间配置 → 空间信息 → 数据管理：删除空间（输入空间名、勾选已知悉）。
 * - 进到已删除的空间时顶部一条提示，管理员可以撤销删除。
 * - 空间列表里单独列出自己管理的、已删除的空间。
 * - 企业管理 → 空间回收站：待彻底删除和已彻底删除的空间，企业管理员可以撤销或提前彻底删除。
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const dateText = (ms: number) => new Date(ms).toLocaleDateString("zh-CN");
/** 离彻底删除还有几天（不足一天按一天算）。 */
export const daysLeft = (deletedAt: number, now = Date.now()) =>
  Math.max(0, Math.ceil((spacePurgeAt(deletedAt) - now) / DAY_MS));

async function restore(spaceId: string, name: string) {
  try {
    await postJson(`/api/spaces/${spaceId}/restore`, {});
    Toast.success(`已撤销删除，空间「${name}」恢复了。`);
  } catch (e) {
    Toast.error(e instanceof Error ? e.message : "撤销失败。");
  }
}

/** 空间信息页的「数据管理」：删除空间。只有空间管理员能看到。 */
export function DeleteSpaceCard({ space }: { space: { id: string; name: string } }) {
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle>数据管理</CardTitle>
        <CardDescription>
          删除后空间进入回收站，{SPACE_TRASH_DAYS} 天内空间管理员和企业管理员可以撤销，到期后连同所有数据彻底删除。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" className="self-start text-danger-600" onClick={() => setOpen(true)}>
          <Trash2 />
          删除空间
        </Button>
      </CardContent>
      {open && <DeleteSpaceDialog space={space} onOpenChange={setOpen} />}
    </Card>
  );
}

function DeleteSpaceDialog({
  space,
  onOpenChange,
}: {
  space: { id: string; name: string };
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = name.trim() === space.name && understood;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await postJson(`/api/spaces/${space.id}/delete`, { name: name.trim() });
      onOpenChange(false);
      Toast.success(`空间「${space.name}」已删除，${SPACE_TRASH_DAYS} 天内可以在空间列表里撤销。`);
      navigate({ to: "/" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败。");
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent title={`删除空间「${space.name}」`}>
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-fg-muted text-sm">
            <li>空间会从所有人的空间列表、搜索和我的工作里消失，成员不能再进入。</li>
            <li>空间管理员还能进入查看；自动化规则和 Webhook 照常运行。</li>
            <li>所有空间管理员会收到通知。</li>
            <li>
              {SPACE_TRASH_DAYS}{" "}
              天内空间管理员和企业管理员可以撤销删除；到期后空间的配置、工作项、附件和动态全部彻底删除，不能恢复。
            </li>
          </ul>
          <Field label={`输入空间名称「${space.name}」确认`}>
            <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </Field>
          <Checkbox checked={understood} onChange={(e) => setUnderstood(e.target.checked)}>
            我已知悉删除空间的影响
          </Checkbox>
          {error && <ErrorBanner>{error}</ErrorBanner>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" variant="danger" disabled={!ready || busy}>
              {busy ? "删除中…" : "删除空间"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 进到已删除的空间时页面顶部的提示（只有空间管理员能进来）。 */
export function DeletedSpaceBanner({ spaceId }: { spaceId: string | undefined }) {
  const [space] = useQuery(spaceId ? queries.spaces.byId({ id: spaceId }) : undefined);
  if (!space?.deletedAt) return null;
  return (
    <section
      aria-label="空间已删除"
      className="flex shrink-0 items-center gap-3 border-line-subtle border-b bg-danger-50 px-6 py-2 text-danger-600 text-sm"
    >
      <Trash2 className="size-4 shrink-0" />
      <span className="flex-1">
        这个空间已删除，{dateText(spacePurgeAt(space.deletedAt))} 将彻底删除。现在只有空间管理员能看到它。
      </span>
      <Button size="sm" variant="outline" onClick={() => restore(space.id, space.name)}>
        <Undo2 />
        撤销删除
      </Button>
    </section>
  );
}

/** 空间列表里：自己管理的、已删除的空间。没有时什么都不显示。 */
export function DeletedSpacesSection() {
  const [spaces] = useQuery(queries.spaces.deletedMine());
  if (spaces.length === 0) return null;
  return (
    <Section title="已删除的空间" className="mt-4">
      <p className="text-fg-subtle text-sm">这些空间在回收站里，只有空间管理员能看到。到期后彻底删除，之前可以撤销。</p>
      <ul
        aria-label="已删除的空间"
        className="flex flex-col divide-y divide-line-subtle rounded-lg border border-line-subtle"
      >
        {spaces.map((s) => (
          <li key={s.id} className="flex h-12 items-center gap-3 px-3 text-sm">
            <span className="flex min-w-0 flex-col leading-tight">
              <Link
                to="/spaces/$spaceId/home"
                params={{ spaceId: s.id }}
                className="truncate font-medium hover:underline"
              >
                {s.name}
              </Link>
              <span className="truncate text-fg-subtle text-xs">
                {s.deleter?.name ?? "有人"} 删除于 {dateText(s.deletedAt ?? 0)}
              </span>
            </span>
            <span className="ml-auto shrink-0 text-warning-600 text-xs">{daysLeft(s.deletedAt ?? 0)} 天后彻底删除</span>
            <Button size="sm" variant="outline" onClick={() => restore(s.id, s.name)}>
              撤销删除
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

interface TrashData {
  pending: {
    id: string;
    name: string;
    deletedAt: string;
    purgeAt: string;
    deletedByName: string | null;
    admins: string[];
  }[];
  purged: { id: string | null; name: string | null; at: string; actorName: string | null }[];
}

/** 企业管理 → 空间回收站。 */
export function SpaceTrashPanel() {
  const zero = useZero();
  const [data, setData] = useState<TrashData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api("/api/space-trash");
    const body = (await res.json().catch(() => ({}))) as TrashData & { error?: string };
    if (!res.ok) setError(body.error ?? "加载失败。");
    else setData(body);
  }, []);
  // 换了人登录也重新取
  useEffect(() => {
    void zero.userID;
    void load();
  }, [load, zero.userID]);

  async function act(path: string, done: string) {
    setError(null);
    try {
      await postJson(path, {});
      Toast.success(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败。");
    }
    await load();
  }

  if (!data) return error ? <ErrorBanner>{error}</ErrorBanner> : <p className="text-fg-subtle text-sm">加载中…</p>;

  return (
    <div className="flex flex-col gap-8">
      <p className="text-fg-muted text-sm">
        空间删除后在这里保留 {SPACE_TRASH_DAYS}{" "}
        天，到期自动彻底删除。彻底删除会清掉空间的配置、工作项、附件和动态，不能恢复；审计日志保留。
      </p>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <Section title={`待彻底删除（${data.pending.length}）`}>
        {data.pending.length === 0 ? (
          <EmptyState title="没有待删除的空间" className="py-6" />
        ) : (
          <ul
            aria-label="待彻底删除的空间"
            className="flex flex-col divide-y divide-line-subtle rounded-lg border border-line-subtle"
          >
            {data.pending.map((s) => (
              <li key={s.id} className="flex min-h-12 items-center gap-3 px-3 py-2 text-sm">
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="truncate font-medium">{s.name}</span>
                  <span className="truncate text-fg-subtle text-xs">
                    {s.deletedByName ?? "有人"} 删除于 {dateText(Date.parse(s.deletedAt))}
                    {s.admins.length > 0 && ` · 空间管理员 ${s.admins.join("、")}`}
                  </span>
                </span>
                <span className="ml-auto shrink-0 text-warning-600 text-xs">
                  {dateText(Date.parse(s.purgeAt))} 彻底删除
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => act(`/api/spaces/${s.id}/restore`, `已撤销删除，空间「${s.name}」恢复了。`)}
                >
                  撤销删除
                </Button>
                <Popconfirm
                  title={`彻底删除空间「${s.name}」？`}
                  content="空间的所有数据会马上删除，不能恢复。"
                  okText="彻底删除"
                  okType="danger"
                  onConfirm={() => act(`/api/spaces/${s.id}/purge`, `空间「${s.name}」已彻底删除。`)}
                >
                  <Button size="sm" variant="ghost" className="text-danger-600">
                    彻底删除
                  </Button>
                </Popconfirm>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="已彻底删除">
        {data.purged.length === 0 ? (
          <EmptyState title="还没有彻底删除过空间" className="py-6" />
        ) : (
          <ul
            aria-label="已彻底删除的空间"
            className="flex flex-col divide-y divide-line-subtle rounded-lg border border-line-subtle"
          >
            {data.purged.map((s) => (
              <li key={`${s.id}-${s.at}`} className="flex h-10 items-center gap-3 px-3 text-sm">
                <span className="truncate">{s.name}</span>
                <span className="ml-auto shrink-0 text-fg-subtle text-xs">
                  {s.actorName ? `${s.actorName} 提前彻底删除` : "到期自动彻底删除"} · {dateText(Date.parse(s.at))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
