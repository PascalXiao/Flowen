import type { Condition } from "../flow/condition.ts";
import { cond } from "../flow/condition.ts";
import type { CompletionMode, FlowDefinition, NodeDefinition } from "../flow/definition.ts";

/**
 * 示例流程：一个虚构的「App 新版本」从提案、设计、开发到发布和运营的流程（项目类工作项）。
 * 演示页、模板中心的示例模板和测试都用它，覆盖了会签、卡点、裁剪、子工作项驱动、自动节点和阶段回退。
 * 「接口联调」「安全扫描」没有卡点，到达即自动完成；「功能冻结」要等「功能是否冻结」填 Y 才自动完成。
 */
export const F = {
  needMigration: "是否需要数据迁移",
  needCampaign: "是否需要市场活动",
  needInterview: "是否需要用户访谈",
  needVideo: "是否需要演示视频",
  featureFrozen: "功能是否冻结",
  needCompliance: "是否需要合规审查",
  linkedRelease: "关联版本号",
} as const;

const EXPLORE = "探索阶段";
const DESIGN = "设计阶段";
const BUILD = "构建阶段";
const RELEASE = "发布阶段";
const OPERATE = "运营阶段";

interface Opts {
  mode?: CompletionMode;
  roles?: string[];
  visible?: Condition;
  gate?: Condition;
  stage?: string;
}

function build(): FlowDefinition {
  const nodes: NodeDefinition[] = [];
  const edges: { from: string; to: string }[] = [];
  const n = (key: string, name: string, preds: string[], o: Opts = {}) => {
    nodes.push({
      key,
      name,
      completion: o.mode ?? "singleConfirm",
      ownerRoles: o.roles ?? [],
      ...(o.visible && { visibility: o.visible }),
      ...(o.gate && { gate: o.gate }),
      ...(o.stage && { stageOnArrival: o.stage }),
    });
    for (const from of preds) edges.push({ from, to: key });
  };

  const yes = (field: string) => cond.equal(field, "是");
  const sub = "subItemDriven" as const;

  // 探索：提案要产品、财务、技术三方会签，并且先填好版本号
  n("start", "开始", [], { mode: "auto", roles: ["产品经理"], stage: EXPLORE });
  n("proposal", "版本提案", ["start"], {
    mode: "allConfirm",
    roles: ["产品经理", "财务负责人", "技术负责人"],
    gate: cond.notEmpty(F.linkedRelease),
    stage: EXPLORE,
  });
  n("budget", "预算评估", ["proposal"], { roles: ["财务"], stage: EXPLORE });
  n("scope_review", "范围评审", ["budget"], { mode: sub, stage: DESIGN });

  // 设计：交互和技术方案并行；要迁移数据时多走一条迁移支线
  n("ux_design", "交互设计", ["scope_review"], { roles: ["设计师"], stage: DESIGN });
  n("tech_design", "技术方案", ["scope_review"], { roles: ["技术负责人"], stage: DESIGN });
  n("migration_plan", "数据迁移方案", ["scope_review"], { roles: ["后端"], visible: yes(F.needMigration) });
  n("migration_rehearsal", "迁移演练", ["migration_plan"], { roles: ["运维"], visible: yes(F.needMigration) });
  n("user_interview", "用户访谈", ["ux_design"], { roles: ["用户研究"], visible: yes(F.needInterview) });
  n("design_review", "设计评审", ["ux_design", "tech_design", "migration_rehearsal"], { mode: sub, stage: DESIGN });

  // 构建：前后端并行，联调自动完成；成本复核故意把阶段改回设计，演示阶段回退的校验提示
  n("frontend", "前端开发", ["design_review"], { mode: sub, stage: BUILD });
  n("backend", "后端开发", ["design_review"], { mode: sub, stage: BUILD });
  n("cost_review", "云资源成本复核", ["backend"], { roles: ["财务"], stage: DESIGN });
  n("integration", "接口联调", ["frontend", "backend"], { mode: "auto", stage: BUILD });
  n("security_scan", "安全扫描", ["integration"], { mode: "auto" });
  n("compliance", "合规审查", ["security_scan"], { roles: ["法务"], visible: yes(F.needCompliance) });
  n("feature_freeze", "功能冻结", ["integration"], {
    mode: "auto",
    gate: cond.equal(F.featureFrozen, "Y"),
    stage: BUILD,
  });
  n("regression", "回归测试", ["feature_freeze"], { mode: sub });
  n("perf_test", "性能测试", ["feature_freeze"], { mode: sub });
  n("tracking", "埋点核对", ["feature_freeze"], { roles: ["数据分析"] });
  n("release_review", "发布评审", ["regression", "perf_test", "tracking", "compliance"], {
    mode: sub,
    stage: RELEASE,
  });

  // 发布：评审后五件事并行，对外内容等截图和视频都好了再审
  n("deploy", "生产环境部署", ["release_review"], { roles: ["运维"], stage: RELEASE });
  n("release_notes", "发布说明", ["release_review"], { roles: ["产品经理"], stage: RELEASE });
  n("beta_feedback", "内测反馈汇总", ["release_review"], { roles: ["客服"], stage: RELEASE });
  n("store_listing", "应用商店资料", ["release_review"], { roles: ["市场"], stage: RELEASE });
  n("support_training", "客服培训", ["release_review"], { roles: ["客服"], stage: RELEASE });
  n("screenshots", "宣传截图", ["release_notes"], { mode: sub });
  n("demo_video", "演示视频", ["release_notes"], { mode: sub, visible: yes(F.needVideo) });
  n("content_review", "对外内容审核", ["screenshots", "demo_video"], { roles: ["法务", "市场"] });
  n("campaign", "市场活动（如有）", ["store_listing"], { roles: ["市场"], visible: yes(F.needCampaign) });
  n("go_live", "全量发布", ["deploy", "content_review", "store_listing"], { roles: ["项目经理"], stage: RELEASE });

  // 运营
  n("monitoring", "上线监控", ["go_live"], { roles: ["运维"], stage: OPERATE });
  n("wrap_up", "版本总结", ["monitoring"], { roles: ["项目经理"], stage: OPERATE });

  return { key: "standard", version: 1, nodes, edges };
}

export const demoFlow = build();

/** 每个有负责角色的节点，用角色名当用户 id 做负责人，便于测试里按角色确认。 */
export const ownersByRole: Record<string, string[]> = Object.fromEntries(
  demoFlow.nodes.filter((n) => n.ownerRoles.length > 0).map((n) => [n.key, [...n.ownerRoles]]),
);
