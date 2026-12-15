import { feishuConfigFromEnv } from "@fp/server";

/** 运行配置，全部来自环境变量，默认值对应本机 docker compose。 */
export const config = {
  databaseUrl: process.env.DATABASE_URL ?? "postgresql://flowen:flowen@localhost:5432/flowen",
  temporalAddress: process.env.TEMPORAL_ADDRESS ?? "localhost:7233",
  temporalNamespace: process.env.TEMPORAL_NAMESPACE ?? "default",
  taskQueue: process.env.TEMPORAL_TASK_QUEUE ?? "fp-events",
  /** Webhook 允许推送到内网和本机地址。默认不允许，只在测试或全内网部署时打开。 */
  webhookAllowPrivate: process.env.WEBHOOK_ALLOW_PRIVATE === "true",
  /** 附件目录（和 api 同一个卷）。彻底删除空间时连附件文件一起删；没配时只删数据库里的记录。 */
  filesDir: process.env.FILES_DIR || null,
  /** 组织架构自动同步用的飞书应用（FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_BASE_URL）；没配时不同步。 */
  feishu: feishuConfigFromEnv(),
};
