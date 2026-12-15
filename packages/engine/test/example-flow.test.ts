import { beforeEach, describe, expect, it } from "vitest";
import { FlowEngine, FlowGraph, validateFlow, type WorkItemState } from "../src/index.ts";
import { demoFlow, F, ownersByRole } from "../src/samples/example-flow.ts";

/** 设计文档「示例空间用例清单」里只涉及流程引擎的那几条。 */
describe("示例流程", () => {
  const engine = new FlowEngine(demoFlow);
  const admin = { userId: "admin", isSuperAdmin: true };
  let fields: Record<string, unknown>;

  beforeEach(() => {
    fields = {
      [F.needMigration]: "是",
      [F.needCampaign]: "是",
      [F.needInterview]: "否",
      [F.needVideo]: "是",
      [F.needCompliance]: "是",
      [F.linkedRelease]: "v2.0",
    };
  });

  const start = () => engine.start(fields, ownersByRole).state;
  const at = (state: WorkItemState, key: string) => state.nodes[key]?.state;

  /** 把指定的进行中节点按它们自己的完成方式推过去。 */
  function pass(state: WorkItemState, ...keys: string[]) {
    for (const key of keys) {
      const node = engine.graph.node(key);
      const runtime = state.nodes[key];
      expect(runtime?.state, `${node.name} 应为进行中`).toBe("inProgress");
      if (!runtime) return;
      if (node.completion === "subItemDriven") engine.completeBySubItem(state, key, fields);
      else if (node.completion === "auto") engine.confirm(state, key, admin, fields);
      else if (node.completion === "allConfirm")
        for (const owner of runtime.owners) engine.confirm(state, key, { userId: owner }, fields);
      else engine.confirm(state, key, { userId: runtime.owners[0] as string }, fields);
    }
  }

  const throughDesignReview = [
    "proposal",
    "budget",
    "scope_review",
    "ux_design",
    "tech_design",
    "migration_plan",
    "migration_rehearsal",
    "design_review",
  ];
  const throughReleaseReview = [
    ...throughDesignReview,
    "frontend",
    "backend",
    "compliance",
    "regression",
    "perf_test",
    "tracking",
    "release_review",
  ];

  it("has 33 nodes, 41 edges, 6 leaves and passes validation", () => {
    expect(demoFlow.nodes).toHaveLength(33);
    expect(demoFlow.edges).toHaveLength(41);
    expect(new FlowGraph(demoFlow).leaves).toHaveLength(6);
    expect(validateFlow(demoFlow).errors).toEqual([]);
  });

  it("flags the stage regression on 云资源成本复核", () => {
    expect(validateFlow(demoFlow).warnings).toContainEqual(expect.stringContaining("云资源成本复核"));
  });

  it("auto-completes start and waits on the proposal in the explore stage", () => {
    const state = start();
    expect(at(state, "start")).toBe("completed");
    expect(at(state, "proposal")).toBe("inProgress");
    expect(state.stage).toBe("探索阶段");
  });

  it("needs all three signers and a release number on the proposal", () => {
    const state = start();
    engine.confirm(state, "proposal", { userId: "产品经理" }, fields);
    engine.confirm(state, "proposal", { userId: "财务负责人" }, fields);
    expect(at(state, "proposal")).toBe("inProgress");

    fields[F.linkedRelease] = null;
    expect(() => engine.confirm(state, "proposal", { userId: "技术负责人" }, fields)).toThrow("流转条件");

    fields[F.linkedRelease] = "v2.0";
    engine.confirm(state, "proposal", { userId: "技术负责人" }, fields);
    expect(at(state, "proposal")).toBe("completed");
  });

  it("skips the migration branch and lets design review wait only on the two designs", () => {
    fields[F.needMigration] = "否";
    const state = start();
    pass(state, "proposal", "budget", "scope_review");

    for (const key of ["migration_plan", "migration_rehearsal"]) expect(at(state, key)).toBe("skipped");
    pass(state, "ux_design");
    expect(at(state, "design_review")).toBe("notStarted");

    pass(state, "tech_design");
    expect(at(state, "design_review")).toBe("inProgress");
  });

  it("auto-completes 功能冻结 when the field turns Y, and members cannot force it", () => {
    const state = start();
    pass(state, ...throughDesignReview, "frontend", "backend");

    // 接口联调没有卡点，到达即自动完成
    expect(at(state, "integration")).toBe("completed");
    expect(at(state, "feature_freeze")).toBe("inProgress");
    expect(() => engine.confirm(state, "feature_freeze", { userId: "技术负责人" }, fields)).toThrow("超管");

    fields[F.featureFrozen] = "Y";
    engine.onFieldsChanged(state, fields);
    expect(at(state, "feature_freeze")).toBe("completed");
    for (const key of ["regression", "perf_test", "tracking"]) expect(at(state, key)).toBe("inProgress");
  });

  it("fans out to five nodes after the release review", () => {
    fields[F.featureFrozen] = "Y";
    const state = start();
    pass(state, ...throughReleaseReview);

    for (const key of ["deploy", "release_notes", "beta_feedback", "store_listing", "support_training"])
      expect(at(state, key)).toBe("inProgress");
    expect(state.stage).toBe("发布阶段");
  });

  it("makes the content review wait for both assets unless the video is turned off", () => {
    fields[F.featureFrozen] = "Y";
    const state = start();
    pass(state, ...throughReleaseReview, "release_notes", "screenshots");
    expect(at(state, "content_review")).toBe("notStarted");

    fields[F.needVideo] = "否";
    engine.onFieldsChanged(state, fields);
    expect(at(state, "demo_video")).toBe("skipped");
    expect(at(state, "content_review")).toBe("inProgress");
  });

  it("completes the project once every visible leaf is done", () => {
    fields[F.featureFrozen] = "Y";
    const state = start();

    for (let round = 0; round < 60 && state.status === "inProgress"; round++) {
      const open = Object.entries(state.nodes).find(([, n]) => n.state === "inProgress");
      expect(open, "流程卡住了：没有进行中的节点").toBeDefined();
      if (open) pass(state, open[0]);
    }

    expect(state.status).toBe("completed");
    expect(at(state, "user_interview")).toBe("skipped");
    expect(state.stage).toBe("运营阶段");
  });
});
