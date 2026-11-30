import { ArrowLeftOutlined, LockOutlined } from "@ant-design/icons";
import { Alert, Button, Card } from "antd";
import { Link } from "react-router-dom";
import "./permission-access-notice.css";

interface PermissionAccessNoticeProps {
  title: string;
  description: string;
  permissionLabel?: string;
  backTo?: string;
  backLabel?: string;
}

/**
 * 公开功能模块的无权限引导卡片：
 * 展示模块标题、功能说明，并提示用户向超级管理员申请开通使用权限。
 */
export function PermissionAccessNotice({
  title,
  description,
  permissionLabel,
  backTo,
  backLabel,
}: PermissionAccessNoticeProps) {
  return (
    <div className="permission-access-notice">
      <Card className="permission-access-notice__card">
        <div className="permission-access-notice__header">
          <span className="permission-access-notice__icon" aria-hidden="true">
            <LockOutlined />
          </span>
          <div className="permission-access-notice__meta">
            <h2>{title}</h2>
            <p>{description}</p>
          </div>
        </div>
        <Alert
          type="warning"
          showIcon
          title={`当前账号暂无${permissionLabel || "使用权限"}`}
          description="该功能对所有用户公开展示，如需使用请向超级管理员申请开通。"
        />
        {backTo && (
          <div className="permission-access-notice__actions">
            <Link to={backTo}>
              <Button icon={<ArrowLeftOutlined />}>
                {backLabel || "返回"}
              </Button>
            </Link>
          </div>
        )}
      </Card>
    </div>
  );
}
