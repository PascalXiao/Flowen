import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/page";
import { ImportDemo } from "@/pages/SpacePage";

/** 空间里还没有工作项类型时的提示：管理员可以导入示例模板或去空间配置。仪表盘和空间主页共用。 */
export function SpaceSetupNotice({ spaceId, isAdmin }: { spaceId: string; isAdmin: boolean }) {
  return (
    <div className="rounded-lg border border-line-subtle bg-surface shadow-card">
      <EmptyState
        title="空间里还没有工作项"
        description={
          isAdmin
            ? "可以导入 示例流程 作为演示，也可以在空间配置里新建工作项，自己配置角色、字段和流程。"
            : "请空间管理员先在空间配置里配置工作项。"
        }
        action={
          isAdmin && (
            <div className="flex gap-2">
              <ImportDemo spaceId={spaceId} />
              <Button variant="outline" asChild>
                <Link to="/spaces/$spaceId/setting/$tab" params={{ spaceId, tab: "workObjectSetting" }}>
                  空间配置
                </Link>
              </Button>
            </div>
          )
        }
      />
    </div>
  );
}
