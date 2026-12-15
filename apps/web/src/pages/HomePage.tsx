import {
  clockFor,
  mutators,
  queries,
  type HomeCard as SpaceHomeCard,
  usesClock,
  type WorkItemFilterArgs,
} from "@fp/sync";
import { useQuery, useZero } from "@rocicorp/zero/react";
import { Link, useParams } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowUp,
  CalendarRange,
  ChartPie,
  FileText,
  ListChecks,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { useActiveSpace } from "@/components/AppShell";
import { SpaceSetupNotice } from "@/components/SpaceSetupNotice";
import { UserChip } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { ErrorBanner, PageBody, PageHeader } from "@/components/ui/page";
import { StageTag, StatusTag } from "@/components/ui/tag";
import { useWithTeams } from "@/lib/org";
import { cn, newId } from "@/lib/utils";
import { MetricChartCard } from "@/pages/MetricsPage";
import { PeopleTable, usePeopleSchedule } from "@/pages/SchedulePage";

type Space = NonNullable<ReturnType<typeof useSpace>>;
const useSpace = (spaceId: string) => useQuery(queries.spaces.byId({ id: spaceId }))[0];
type CardKind = SpaceHomeCard["kind"];

/** 没配过主页时的样子：一张空的介绍卡片，列出空间管理员。 */
const DEFAULT_HOME: { cards: SpaceHomeCard[] } = {
  cards: [{ id: "default-description", kind: "description", title: "", text: "", showAdmins: true, wide: true }],
};
/** 视图卡片显示的工作项条数。 */
const VIEW_ROWS = 8;
const KIND_LABEL: Record<CardKind, string> = { description: "描述", view: "视图", schedule: "人员排期", chart: "图表" };

/**
 * 空间主页：空间的介绍和概况。管理员排好卡片（描述、视图、人员排期、图表）后，所有成员看到的都一样。
 * 卡片按顺序两列排，宽卡片占满一行。
 */
export function HomePage() {
  const { spaceId } = useParams({ from: "/app/spaces/$spaceId/home" });
  useActiveSpace(spaceId);
  const zero = useZero();
  const space = useSpace(spaceId);
  const isAdmin = !!space?.members.some((m) => m.userId === zero.userID && m.role === "admin");
  // 编辑中的卡片；null 表示没在编辑
  const [draft, setDraft] = useState<SpaceHomeCard[] | null>(null);
  // 正在设置的卡片：新加的（还不在 draft 里）或已有的
  const [editing, setEditing] = useState<SpaceHomeCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!space) return null;
  const cards = draft ?? (space.home ?? DEFAULT_HOME).cards;

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    const result = await zero.mutate(mutators.space.setHome({ spaceId, cards: draft })).server;
    setSaving(false);
    if (result.type === "error") setError(result.error.message);
    else setDraft(null);
  }
  const move = (index: number, by: number) => {
    if (!draft) return;
    const next = [...draft];
    const [card] = next.splice(index, 1);
    if (card) next.splice(index + by, 0, card);
    setDraft(next);
  };
  const put = (card: SpaceHomeCard) => {
    if (!draft) return;
    setDraft(draft.some((c) => c.id === card.id) ? draft.map((c) => (c.id === card.id ? card : c)) : [...draft, card]);
    setEditing(null);
  };

  return (
    <>
      <PageHeader
        title="空间主页"
        breadcrumb={space.name}
        actions={
          isAdmin &&
          (draft ? (
            <>
              <AddCardMenu
                onPick={(kind) =>
                  kind === "schedule" ? put(blankCard(kind, space)) : setEditing(blankCard(kind, space))
                }
              />
              <Button
                variant="outline"
                onClick={() => {
                  setDraft(null);
                  setError(null);
                }}
              >
                取消
              </Button>
              <Button onClick={save} disabled={saving}>
                保存
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={() => setDraft([...cards])}>
              <Pencil />
              编辑主页
            </Button>
          ))
        }
      />
      <PageBody>
        {space.workItemTypes.length === 0 && !draft && <SpaceSetupNotice spaceId={spaceId} isAdmin={isAdmin} />}
        {draft && (
          <p className="text-sm text-fg-subtle">调整卡片的顺序、宽窄和内容，保存后空间里所有成员看到的主页都会更新。</p>
        )}
        {error && <ErrorBanner>{error}</ErrorBanner>}
        {cards.length === 0 ? (
          <p className="rounded-lg border border-line-subtle border-dashed px-4 py-10 text-center text-sm text-fg-subtle">
            {draft ? "主页上还没有卡片，点「添加卡片」放一张。" : "主页上还没有内容。"}
          </p>
        ) : (
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {cards.map((card, index) => (
              <HomeCard
                key={card.id}
                space={space}
                card={card}
                isAdmin={isAdmin}
                tools={
                  draft && (
                    <CardTools
                      card={card}
                      first={index === 0}
                      last={index === cards.length - 1}
                      onUp={() => move(index, -1)}
                      onDown={() => move(index, 1)}
                      onWide={() => put({ ...card, wide: !card.wide })}
                      onEdit={card.kind === "schedule" ? undefined : () => setEditing(card)}
                      onDelete={() => setDraft(draft.filter((c) => c.id !== card.id))}
                    />
                  )
                }
              />
            ))}
          </div>
        )}
      </PageBody>
      {editing && (
        <CardDialog
          key={editing.id}
          space={space}
          card={editing}
          isNew={!draft?.some((c) => c.id === editing.id)}
          onSave={put}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

/** 一张新卡片的初始内容；人员排期没有要设置的，直接放上去。 */
function blankCard(kind: CardKind, space: Space): SpaceHomeCard {
  const id = newId();
  switch (kind) {
    case "description":
      return { id, kind, title: "", text: "", showAdmins: true, wide: true };
    case "view":
      return { id, kind, viewId: publicViews(space)[0]?.id ?? "", wide: true };
    case "schedule":
      return { id, kind, wide: true };
    case "chart":
      return { id, kind, chartId: space.charts[0]?.id ?? "", wide: false };
  }
}

const publicViews = (space: Space) => space.views.filter((v) => v.visibility === "public");

function AddCardMenu({ onPick }: { onPick: (kind: CardKind) => void }) {
  const items: [CardKind, ReactNode][] = [
    ["description", <FileText key="d" />],
    ["view", <ListChecks key="v" />],
    ["schedule", <CalendarRange key="s" />],
    ["chart", <ChartPie key="c" />],
  ];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">
          <Plus />
          添加卡片
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-40">
        {items.map(([kind, icon]) => (
          <DropdownMenuItem key={kind} onSelect={() => onPick(kind)}>
            {icon}
            {KIND_LABEL[kind]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 编辑时每张卡片右上角的按钮：上移、下移、宽窄、设置、移除。 */
function CardTools({
  card,
  first,
  last,
  onUp,
  onDown,
  onWide,
  onEdit,
  onDelete,
}: {
  card: SpaceHomeCard;
  first: boolean;
  last: boolean;
  onUp: () => void;
  onDown: () => void;
  onWide: () => void;
  onEdit?: () => void;
  onDelete: () => void;
}) {
  const label = KIND_LABEL[card.kind];
  return (
    <div className="flex shrink-0 gap-0.5">
      <Button size="icon" variant="ghost" aria-label={`上移${label}卡片`} disabled={first} onClick={onUp}>
        <ArrowUp />
      </Button>
      <Button size="icon" variant="ghost" aria-label={`下移${label}卡片`} disabled={last} onClick={onDown}>
        <ArrowDown />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        aria-label={card.wide ? `${label}卡片改为半行` : `${label}卡片改为整行`}
        title={card.wide ? "改为半行" : "改为整行"}
        onClick={onWide}
      >
        {card.wide ? <Minimize2 /> : <Maximize2 />}
      </Button>
      {onEdit && (
        <Button size="icon" variant="ghost" aria-label={`设置${label}卡片`} onClick={onEdit}>
          <Pencil />
        </Button>
      )}
      <Button size="icon" variant="ghost" aria-label={`移除${label}卡片`} onClick={onDelete}>
        <Trash2 />
      </Button>
    </div>
  );
}

/** 卡片外框：标题、副标题、右上角的链接或编辑按钮。 */
function Frame({
  title,
  subtitle,
  link,
  tools,
  wide,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  link?: ReactNode;
  tools?: ReactNode;
  wide: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-lg border border-line-subtle bg-surface p-4",
        wide && "lg:col-span-2",
        tools && "outline-dashed outline-1 outline-line outline-offset-2",
      )}
    >
      <div className="flex min-h-7 items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate font-semibold text-sm">{title}</h2>
          {subtitle && <span className="truncate text-fg-subtle text-xs">{subtitle}</span>}
        </div>
        {tools ?? link}
      </div>
      {children}
    </section>
  );
}

function HomeCard({
  space,
  card,
  isAdmin,
  tools,
}: {
  space: Space;
  card: SpaceHomeCard;
  isAdmin: boolean;
  tools: ReactNode;
}) {
  switch (card.kind) {
    case "description":
      return <DescriptionCard space={space} card={card} isAdmin={isAdmin} tools={tools} />;
    case "view":
      return <ViewCard space={space} card={card} tools={tools} />;
    case "schedule":
      return <ScheduleCard space={space} card={card} tools={tools} />;
    case "chart":
      return <ChartCard space={space} card={card} tools={tools} />;
  }
}

function DescriptionCard({
  space,
  card,
  isAdmin,
  tools,
}: {
  space: Space;
  card: Extract<SpaceHomeCard, { kind: "description" }>;
  isAdmin: boolean;
  tools: ReactNode;
}) {
  const admins = space.members.filter((m) => m.role === "admin");
  return (
    <Frame title={card.title || "空间介绍"} subtitle={`${space.members.length} 名成员`} tools={tools} wide={card.wide}>
      {card.text ? (
        <p className="whitespace-pre-wrap break-words text-sm leading-6">{card.text}</p>
      ) : (
        <p className="text-fg-subtle text-sm">
          {isAdmin ? "还没有写空间介绍。点「编辑主页」写下空间的用途、负责人和注意事项。" : "管理员还没有写空间介绍。"}
        </p>
      )}
      {card.showAdmins && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-line-subtle border-t pt-3">
          <span className="text-fg-muted text-xs">空间管理员</span>
          <ul aria-label="空间管理员" className="flex flex-wrap gap-x-3 gap-y-1.5">
            {admins.map((m) => (
              <li key={m.userId}>
                <UserChip name={m.user?.name ?? "—"} id={m.userId} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </Frame>
  );
}

function Missing({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-fg-subtle text-sm">{children}</p>;
}

function ViewCard({
  space,
  card,
  tools,
}: {
  space: Space;
  card: Extract<SpaceHomeCard, { kind: "view" }>;
  tools: ReactNode;
}) {
  const view = publicViews(space).find((v) => v.id === card.viewId);
  if (!view)
    return (
      <Frame title="视图" tools={tools} wide={card.wide}>
        <Missing>这个视图已被删除或改成了个人视图。</Missing>
      </Frame>
    );
  return <ViewCardBody space={space} card={card} view={view} tools={tools} />;
}

function ViewCardBody({
  space,
  card,
  view,
  tools,
}: {
  space: Space;
  card: Extract<SpaceHomeCard, { kind: "view" }>;
  view: Space["views"][number];
  tools: ReactNode;
}) {
  const withTeams = useWithTeams();
  const base = (view.filter ?? {}) as WorkItemFilterArgs;
  const filter = view.kind === "fixed" ? { ...base, viewId: view.id } : base;
  const queryFilter = withTeams(
    usesClock(filter) ? { ...filter, clock: clockFor(space.timezone ?? "Asia/Shanghai") } : filter,
  );
  const [rows, details] = useQuery(
    queries.workItems.list({
      spaceId: space.id,
      filter: queryFilter,
      tab: "all",
      limit: VIEW_ROWS + 1,
      needs: { fields: [], nodes: "none", relations: false, relatedFields: [], roles: [] },
    }),
  );
  const type = space.workItemTypes.find((t) => t.id === filter.typeIds?.[0]);
  const shown = rows.slice(0, VIEW_ROWS);
  return (
    <Frame
      title={view.name}
      subtitle={[type?.name, view.kind === "fixed" ? "固定视图" : "条件视图"].filter(Boolean).join(" · ")}
      tools={tools}
      wide={card.wide}
      link={
        type && (
          <Link
            to="/spaces/$spaceId/$typeKey"
            params={{ spaceId: space.id, typeKey: type.key }}
            search={{ view: view.id }}
            className="shrink-0 text-accent text-sm hover:underline"
          >
            查看全部
          </Link>
        )
      }
    >
      {shown.length === 0 ? (
        <Missing>{details.type === "complete" ? "视图里没有工作项。" : "加载中…"}</Missing>
      ) : (
        <table aria-label={`${view.name}的工作项`} className="w-full table-fixed text-sm">
          <thead className="text-left text-fg-muted text-xs">
            <tr className="border-line-subtle border-b">
              <th className="h-8 font-normal">名称</th>
              <th className="w-28 font-normal">阶段</th>
              <th className="w-24 font-normal">状态</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((item) => (
              <tr key={item.id} className="h-9 border-line-subtle border-b last:border-b-0">
                <td className="truncate pr-3">
                  <Link to="/items/$itemId" params={{ itemId: item.id }} className="hover:text-accent">
                    {item.name}
                  </Link>
                </td>
                <td className="truncate pr-2">
                  <StageTag stage={item.stage} />
                </td>
                <td>
                  <StatusTag status={item.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > VIEW_ROWS && <span className="text-fg-subtle text-xs">只显示前 {VIEW_ROWS} 条。</span>}
    </Frame>
  );
}

function ScheduleCard({
  space,
  card,
  tools,
}: {
  space: Space;
  card: Extract<SpaceHomeCard, { kind: "schedule" }>;
  tools: ReactNode;
}) {
  const [items] = useQuery(queries.workItems.plansBySpace({ spaceId: space.id }));
  const people = usePeopleSchedule(items, false);
  const nameOf = (id: string) => space.members.find((m) => m.userId === id)?.user?.name ?? "—";
  return (
    <Frame
      title="人员排期"
      subtitle="每人负责的进行中节点"
      tools={tools}
      wide={card.wide}
      link={
        <Link
          to="/spaces/$spaceId/schedule"
          params={{ spaceId: space.id }}
          className="shrink-0 text-accent text-sm hover:underline"
        >
          查看排期
        </Link>
      }
    >
      {people.length === 0 ? (
        <Missing>还没有人负责节点。</Missing>
      ) : (
        <PeopleTable people={people} nameOf={nameOf} bare />
      )}
    </Frame>
  );
}

function ChartCard({
  space,
  card,
  tools,
}: {
  space: Space;
  card: Extract<SpaceHomeCard, { kind: "chart" }>;
  tools: ReactNode;
}) {
  const chart = space.charts.find((c) => c.id === card.chartId);
  if (!chart)
    return (
      <Frame title="图表" tools={tools} wide={card.wide}>
        <Missing>这张图表已被删除。</Missing>
      </Frame>
    );
  // 图表卡片自带边框和标题；编辑时在它上面加一条工具栏
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", card.wide && "lg:col-span-2")}>
      {tools && (
        <div className="flex items-center justify-between rounded-md border border-line border-dashed px-2 py-0.5">
          <span className="text-fg-subtle text-xs">图表</span>
          {tools}
        </div>
      )}
      <MetricChartCard space={space} chart={chart} />
    </div>
  );
}

/** 添加或设置一张卡片。 */
function CardDialog({
  space,
  card,
  isNew,
  onSave,
  onClose,
}: {
  space: Space;
  card: SpaceHomeCard;
  isNew: boolean;
  onSave: (card: SpaceHomeCard) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(card);
  const views = publicViews(space);
  const typeName = (typeIds: readonly string[] | undefined) =>
    space.workItemTypes.find((t) => t.id === typeIds?.[0])?.name;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave(value);
  };
  const blocked =
    (value.kind === "view" && !views.some((v) => v.id === value.viewId)) ||
    (value.kind === "chart" && !space.charts.some((c) => c.id === value.chartId));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={`${isNew ? "添加" : "设置"}${KIND_LABEL[card.kind]}卡片`}>
        <form className="flex flex-col gap-4" onSubmit={submit}>
          {value.kind === "description" && (
            <>
              <Field label="标题" hint="不填时显示「空间介绍」。">
                <Input
                  value={value.title}
                  maxLength={60}
                  onChange={(e) => setValue({ ...value, title: e.target.value })}
                />
              </Field>
              <Field label="内容">
                <Textarea
                  value={value.text}
                  maxLength={5000}
                  rows={6}
                  placeholder="空间的用途、负责人、使用约定……"
                  onChange={(e) => setValue({ ...value, text: e.target.value })}
                />
              </Field>
              <Checkbox
                checked={value.showAdmins}
                onChange={(e) => setValue({ ...value, showAdmins: e.target.checked })}
              >
                显示空间管理员
              </Checkbox>
            </>
          )}
          {value.kind === "view" &&
            (views.length === 0 ? (
              <p className="text-fg-subtle text-sm">空间里还没有公共视图。先在工作项列表里保存一个公共视图。</p>
            ) : (
              <Field label="视图" hint="主页对所有成员可见，只能放公共视图。">
                <Select value={value.viewId} onChange={(e) => setValue({ ...value, viewId: e.target.value })}>
                  {views.map((v) => {
                    const type = typeName((v.filter as WorkItemFilterArgs | null)?.typeIds);
                    return (
                      <option key={v.id} value={v.id}>
                        {type ? `${type} / ${v.name}` : v.name}
                      </option>
                    );
                  })}
                </Select>
              </Field>
            ))}
          {value.kind === "chart" &&
            (space.charts.length === 0 ? (
              <p className="text-fg-subtle text-sm">空间里还没有图表。先在度量页里新建一张。</p>
            ) : (
              <Field label="图表">
                <Select value={value.chartId} onChange={(e) => setValue({ ...value, chartId: e.target.value })}>
                  {space.charts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ))}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={blocked}>
              {isNew ? "添加" : "确定"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
