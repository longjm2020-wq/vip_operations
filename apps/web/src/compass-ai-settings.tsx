import { Alert } from "antd";
import { useUser } from "./shared";
import { AiModelManagementPage } from "./ai-model-management";

export function CompassAISettingsPage() {
  const user = useUser();
  if (
    !user.roleCodes?.includes("SUPER_ADMIN") ||
    !user.permissions.includes("analytics.manage")
  )
    return <Alert type="warning" title="仅超级管理员可以配置 AI 模型" />;
  return <AiModelManagementPage />;
}
