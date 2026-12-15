import type { Database } from "@fp/db";
import {
  cascadeDependencies,
  cascadeLinks,
  cascadeSubItems,
  createMutatorRunner,
  type DeliverOptions,
  deliverWebhook,
  failAutomationRequest,
  failWebhookDelivery,
  fetchFeishuOrg,
  matchRules,
  matchWebhooks,
  notify,
  pendingRequests,
  purgeExpiredSpaces,
  runAutoOrgSync,
  runRule,
  sendAutomationRequest,
  tickAutomations,
  WebhookBlockedError,
} from "@fp/server";
import { ApplicationFailure, Context } from "@temporalio/activity";
import { config } from "./config.ts";

export interface ProcessEventResult {
  eventId: number;
  /** 被这条事件触发的规则：已启用，触发器和条件都满足。 */
  matchedRuleIds: string[];
  /** 要推送这条事件的 Webhook。 */
  webhookIds: string[];
}

/**
 * activity 是 workflow 里唯一可以碰数据库和网络的地方。
 * 每个 activity 都必须可以安全重试：Temporal 会在超时或失败时再次调用。
 */
export function createActivities(
  database: Database,
  webhookOptions: DeliverOptions = { allowPrivate: config.webhookAllowPrivate },
) {
  const runner = createMutatorRunner(database);

  return {
    /**
     * 处理一条事件：生成通知，推进子工作项驱动的父节点，放行在等这个节点的别的工作项，找出它触发的自动化规则和要推送的 Webhook。
     * 每步都可以安全重试。
     */
    async processEvent(eventId: number): Promise<ProcessEventResult> {
      await notify(database, eventId);
      await cascadeSubItems(runner, eventId);
      await cascadeDependencies(runner, eventId);
      await cascadeLinks(runner, eventId);
      return {
        eventId,
        matchedRuleIds: await matchRules(database, eventId),
        webhookIds: await matchWebhooks(database, eventId),
      };
    },

    /** 推送一次 Webhook。失败时抛出，由 workflow 按退避重试；地址被拦截时不再重试。 */
    async deliverWebhook(webhookId: string, eventId: number): Promise<string> {
      try {
        return await deliverWebhook(database, webhookId, eventId, webhookOptions);
      } catch (error) {
        if (error instanceof WebhookBlockedError)
          throw ApplicationFailure.nonRetryable(error.message, "WebhookBlocked");
        throw error;
      }
    },

    /** 重试用完仍然失败，记为失败。 */
    async failWebhook(webhookId: string, eventId: number): Promise<void> {
      await failWebhookDelivery(database, webhookId, eventId);
    },

    /**
     * 时钟每个整点调一次：给到点的定时规则和动态时间规则写事件；顺带彻底删除回收站里到期的空间，
     * 以及到时间的组织架构自动同步（每天一次）。都可以安全重试。
     * （放在同一个 activity 里，不改时钟 workflow 的步骤，已经在跑的时钟不受影响。）
     */
    async tickAutomations(slot: number): Promise<number> {
      const fired = await tickAutomations(database, slot);
      await purgeExpiredSpaces(database, config.filesDir, slot);
      const feishu = config.feishu;
      await runAutoOrgSync(database, feishu ? () => fetchFeishuOrg(feishu) : null);
      return fired;
    },

    /**
     * 执行一条规则。执行记录和动作在同一个事务里提交，重试时不会重复执行。
     * 返回规则登记的、还没发出的外部接口请求，由 workflow 逐个发出。
     */
    async runRule(ruleId: string, eventId: number): Promise<{ status: string; requestIds: string[] }> {
      const status = await runRule(
        runner,
        ruleId,
        eventId,
        Context.current().info.workflowExecution?.workflowId ?? "unknown",
      );
      return { status, requestIds: status === "succeeded" ? await pendingRequests(database, ruleId, eventId) : [] };
    },

    /** 发一次自动化的外部接口请求。失败时抛出，由 workflow 按退避重试；地址被拦截时不再重试。 */
    async sendAutomationRequest(requestId: string): Promise<string> {
      try {
        return await sendAutomationRequest(database, requestId, webhookOptions);
      } catch (error) {
        if (error instanceof WebhookBlockedError)
          throw ApplicationFailure.nonRetryable(error.message, "WebhookBlocked");
        throw error;
      }
    },

    /** 重试用完仍然失败，记为失败。 */
    async failAutomationRequest(requestId: string): Promise<void> {
      await failAutomationRequest(database, requestId);
    },
  };
}

export type Activities = ReturnType<typeof createActivities>;
