import { PermissionChecklist } from "./permission-checklist";
import { BatchEditor } from "./batch-editor";
import { Table } from "./data-table";
import { useMemo, useState } from "react";
import { App, Button, Card, Drawer, Form, Input, Segmented, Select } from "antd";
import { useQuery } from "@tanstack/react-query";
import type {
  UserAiUsageOverviewResponse,
  UserAiUsageSummaryRow,
} from "../../../packages/contracts/src/user-ai-quota";
import { api, queryClient } from "./api";
import {
  Header,
  Row,
  Status,
  useList,
  useCan,
  useUser,
  useOptions,
  options,
  QueryState,
  when,
  UserRoles,
} from "./shared";
import {
  UserAiDetailDrawer,
  UserAiOverviewBanner,
  UserAiQuotaDrawer,
  UserPeriodUsageCell,
  UserQuotaStatusCell,
  UserWindowUsageCell,
} from "./user-ai-quota-panel";
import { AiDailyUsageDashboard } from "./ai-daily-usage-dashboard";
export function AccessPage({ roles = false }: { roles?: boolean }) {
  const [batch, setBatch] = useState(false);
  const [userView, setUserView] = useState<"accounts" | "daily">("accounts");
  const [usageDays, setUsageDays] = useState(30);
  const [quotaTarget, setQuotaTarget] = useState<UserAiUsageSummaryRow | null>(
    null,
  );
  const [detailUserId, setDetailUserId] = useState<string | null>(null);
  const manage = useCan(roles ? "role.manage" : "user.manage");
  const isSuperAdmin = useUser().roleCodes?.includes("SUPER_ADMIN");
  const canEditRole = (r: Row) =>
    manage && r.code !== "SUPER_ADMIN" && (r.code !== "ADMIN" || isSuperAdmin);
  const path = roles ? "/roles" : "/users",
    q = useQuery({ queryKey: [path], queryFn: () => api(path) }),
    usageQuery = useQuery({
      queryKey: ["/users/ai-usage", usageDays],
      enabled: !roles,
      queryFn: () => api(`/users/ai-usage?days=${usageDays}`),
    }),
    roleOptions = useOptions("/roles", !roles),
    permissions = useOptions("/permissions", roles);
  const usageOverview = usageQuery.data?.data as
    | UserAiUsageOverviewResponse
    | undefined;
  const usageByUserId = useMemo(() => {
    const map = new Map<string, UserAiUsageSummaryRow>();
    for (const item of usageOverview?.users || []) {
      map.set(String(item.userId), item);
    }
    return map;
  }, [usageOverview]);
  const [form] = Form.useForm(),
    [open, setOpen] = useState(false),
    [editing, setEditing] = useState<Row | null>(null),
    [busy, setBusy] = useState(false),
    [key, setKey] = useState(crypto.randomUUID());
  const protectedRole = roles && (!!editing ? !canEditRole(editing) : !manage);
  const { message, modal } = App.useApp();
  const reset = (row: Row) => {
    let password = "";
    const requestKey = crypto.randomUUID();
    modal.confirm({
      title: "重置 " + row.displayName + " 的密码",
      content: (
        <Input.Password
          placeholder="新密码，至少12位"
          onChange={(e) => (password = e.target.value)}
        />
      ),
      onOk: async () => {
        if (password.length < 12) {
          message.error("密码至少12位");
          throw Error("Password too short");
        }
        try {
          await api(
            "/users/" + row.id + "/reset-password",
            "POST",
            { newPassword: password },
            requestKey,
          );
          message.success("密码已重置，原会话已撤销");
        } catch (e) {
          message.error((e as Error).message);
          throw e;
        }
      },
    });
  };
  const start = (r?: Row) => {
    setEditing(r || null);
    form.resetFields();
    form.setFieldsValue(r || { status: "ACTIVE" });
    setKey(crypto.randomUUID());
    setOpen(true);
  };
  return (
    <>
      <Header
        title={roles ? "角色权限" : "用户管理"}
        subtitle={
          roles
            ? "权限由后端执行，角色变更后立即在后续请求生效。"
            : "权限由后端执行，角色变更后立即生效；支持按账号监控 AI 模型调用与设置日/月算力上限。"
        }
        extra={
          <>
            {!roles && (
              <Segmented
                value={userView}
                onChange={(v) => setUserView(v as "accounts" | "daily")}
                options={[
                  { label: "账号与算力上限", value: "accounts" },
                  { label: "每日渠道/模型看板", value: "daily" },
                ]}
              />
            )}
            <Button disabled={!manage} onClick={() => setBatch(true)}>
              表格批量编辑
            </Button>
            <Button type="primary" disabled={!manage} onClick={() => start()}>
              新建{roles ? "角色" : "用户"}
            </Button>
          </>
        }
      />
      {!roles && userView === "daily" ? (
        <AiDailyUsageDashboard
          endpoint="/users/ai-daily-usage"
          defaultDays={7}
        />
      ) : (
        <>
          {!roles && (
            <UserAiOverviewBanner
              days={usageDays}
              onDaysChange={setUsageDays}
              overview={usageOverview}
              loading={usageQuery.isFetching}
              error={usageQuery.error}
              onRefresh={() => void usageQuery.refetch()}
            />
          )}
          <Card>
        <QueryState error={q.error} reload={() => q.refetch()} />
        <Table<Row>
          rowKey="id"
          dataSource={q.data?.data || []}
          loading={q.isLoading}
          columns={
            roles
              ? [
                  { title: "角色代码", dataIndex: "code" },
                  { title: "名称", dataIndex: "name" },
                  {
                    title: "权限数量",
                    render: (_, r) => r.permissionCodes?.length,
                  },
                  {
                    title: "操作",
                    render: (_, r) => (
                      <>
                        <Button type="link" onClick={() => start(r)}>
                          {canEditRole(r) ? "编辑权限" : "查看权限"}
                        </Button>
                        {canEditRole(r) && (
                          <Button
                            type="link"
                            danger
                            onClick={() =>
                              modal.confirm({
                                title: "删除角色：" + r.name,
                                content: "仍有用户使用的角色不可删除。",
                                onOk: async () => {
                                  try {
                                    await api(
                                      "/roles/" + r.id,
                                      "DELETE",
                                      {},
                                      crypto.randomUUID(),
                                    );
                                    await queryClient.invalidateQueries();
                                    message.success("已删除");
                                  } catch (e) {
                                    message.error((e as Error).message);
                                    throw e;
                                  }
                                },
                              })
                            }
                          >
                            删除
                          </Button>
                        )}
                      </>
                    ),
                  },
                ]
              : [
                  {
                    title: "用户名 / 角色",
                    dataIndex: "username",
                    render: (name, r) => (
                      <div
                        style={{
                          display: "flex",
                          gap: 8,
                          flexWrap: "wrap",
                          alignItems: "center",
                        }}
                      >
                        <span>{name}</span>
                        <UserRoles names={r.roleNames} />
                      </div>
                    ),
                  },
                  { title: "姓名", dataIndex: "displayName" },
                  {
                    title: "状态",
                    dataIndex: "status",
                    render: (v) => <Status value={v} />,
                  },
                  {
                    title:
                      usageDays === 0
                        ? "模型调用（全部）"
                        : `模型调用（近${usageDays}天）`,
                    render: (_, r) => (
                      <UserWindowUsageCell
                        usage={usageByUserId.get(String(r.id))}
                      />
                    ),
                  },
                  {
                    title: "今日 / 本月算力",
                    render: (_, r) => (
                      <UserPeriodUsageCell
                        usage={usageByUserId.get(String(r.id))}
                      />
                    ),
                  },
                  {
                    title: "算力上限",
                    render: (_, r) => (
                      <UserQuotaStatusCell
                        usage={usageByUserId.get(String(r.id))}
                      />
                    ),
                  },
                  {
                    title: "操作",
                    render: (_, r) => {
                      const usageRow = usageByUserId.get(String(r.id));
                      return (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          <Button
                            type="link"
                            size="small"
                            style={{ paddingInline: 4 }}
                            onClick={() => setDetailUserId(String(r.id))}
                          >
                            算力详情
                          </Button>
                          {manage && (
                            <Button
                              type="link"
                              size="small"
                              style={{ paddingInline: 4 }}
                              disabled={!usageRow}
                              onClick={() => usageRow && setQuotaTarget(usageRow)}
                            >
                              算力上限
                            </Button>
                          )}
                          <Button
                            type="link"
                            size="small"
                            style={{ paddingInline: 4 }}
                            onClick={() => start(r)}
                          >
                            编辑
                          </Button>
                          <Button
                            type="link"
                            size="small"
                            style={{ paddingInline: 4 }}
                            onClick={() => reset(r)}
                          >
                            重置密码
                          </Button>
                        </div>
                      );
                    },
                  },
                ]
          }
        />
      </Card>
        </>
      )}
      <Drawer
        width={roles ? "min(760px, 96vw)" : undefined}
        title={protectedRole ? "查看内置角色权限" : editing ? "编辑" : "新建"}
        open={open}
        onClose={() => setOpen(false)}
        extra={
          <Button
            type="primary"
            loading={busy}
            disabled={protectedRole}
            onClick={async () => {
              const body = await form.validateFields();
              setBusy(true);
              try {
                await api(
                  path + (editing ? "/" + editing.id : ""),
                  editing ? "PATCH" : "POST",
                  body,
                  key,
                );
                setOpen(false);
                message.success("已保存");
                await queryClient.invalidateQueries();
              } catch (e) {
                message.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            保存
          </Button>
        }
      >
        <Form
          disabled={protectedRole}
          layout="vertical"
          form={form}
          onValuesChange={() => setKey(crypto.randomUUID())}
        >
          {roles ? (
            <>
              <Form.Item
                name="code"
                label="角色代码"
                rules={[{ required: true }]}
              >
                <Input disabled={!!editing} />
              </Form.Item>
              <Form.Item
                name="name"
                label="角色名称"
                rules={[{ required: true }]}
              >
                <Input />
              </Form.Item>
              <Form.Item name="permissionCodes" label="权限">
                <PermissionChecklist
                  disabled={protectedRole}
                  codes={(permissions.data?.data || []).map((p: Row) => p.code)}
                />
              </Form.Item>
            </>
          ) : (
            <>
              <Form.Item
                name="username"
                label="用户名"
                rules={[{ required: true }]}
              >
                <Input disabled={!!editing} />
              </Form.Item>
              <Form.Item
                name="displayName"
                label="姓名"
                rules={[{ required: true }]}
              >
                <Input />
              </Form.Item>
              {!editing && (
                <Form.Item
                  name="password"
                  label="初始密码（至少12位）"
                  rules={[{ required: true, min: 12 }]}
                >
                  <Input.Password />
                </Form.Item>
              )}
              <Form.Item
                name="roleIds"
                label="角色"
                rules={[{ required: true }]}
              >
                <Select mode="multiple" options={options(roleOptions.data)} />
              </Form.Item>
              <Form.Item name="status" label="状态">
                <Select
                  options={[
                    { value: "ACTIVE", label: "正常" },
                    { value: "INACTIVE", label: "已停用" },
                  ]}
                />
              </Form.Item>
            </>
          )}
        </Form>
      </Drawer>
      {batch && (
        <BatchEditor
          title={roles ? "角色名称" : "用户资料"}
          allowCreate={false}
          initial={(q.data?.data || []).filter(
            (r: Row) => !roles || canEditRole(r),
          )}
          fields={
            roles
              ? [
                  { key: "code", label: "角色代码", readonly: true },
                  { key: "name", label: "角色名称", required: true },
                ]
              : [
                  { key: "username", label: "用户名", readonly: true },
                  { key: "displayName", label: "姓名", required: true },
                  { key: "status", label: "状态", type: "status" },
                ]
          }
          saveRow={(body, key, original) =>
            api(path + "/" + original!.id, "PATCH", body, key)
          }
          onClose={() => setBatch(false)}
        />
      )}
      {!roles && (
        <>
          <UserAiQuotaDrawer
            target={quotaTarget}
            onClose={() => setQuotaTarget(null)}
          />
          <UserAiDetailDrawer
            userId={detailUserId}
            days={usageDays}
            canManage={manage}
            onClose={() => setDetailUserId(null)}
            onOpenQuota={(row) => {
              setDetailUserId(null);
              setQuotaTarget(row);
            }}
          />
        </>
      )}
    </>
  );
}
export function AuditPage() {
  const q = useList("/audit-logs");
  return (
    <>
      <Header
        title="操作日志"
        subtitle="业务变化、操作者和前后值。日志只读，不可修改。"
      />
      <Card>
        <QueryState error={q.error} reload={() => q.refetch()} />
        <Table<Row>
          rowKey="id"
          dataSource={q.items}
          loading={q.isLoading}
          columns={[
            { title: "时间", dataIndex: "occurredAt", render: when },
            { title: "操作人", dataIndex: "actorLabel" },
            { title: "动作", dataIndex: "action" },
            { title: "业务类型", dataIndex: "entityType" },
            { title: "记录 ID", dataIndex: "entityId" },
            { title: "原因", dataIndex: "reason" },
          ]}
          expandable={{
            expandedRowRender: (r) => (
              <div className="form-grid">
                <div>
                  <strong>变更前</strong>
                  <pre>{JSON.stringify(r.beforeData, null, 2)}</pre>
                </div>
                <div>
                  <strong>变更后</strong>
                  <pre>{JSON.stringify(r.afterData, null, 2)}</pre>
                </div>
              </div>
            ),
          }}
          pagination={{
            current: q.page,
            total: q.total,
            pageSize: 20,
            onChange: q.setPage,
            showSizeChanger: false,
          }}
        />
      </Card>
    </>
  );
}
