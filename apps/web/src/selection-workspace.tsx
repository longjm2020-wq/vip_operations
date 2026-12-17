import {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, queryClient } from "./api";
import { UserContext, useUser } from "./shared";
import {
  archiveSelectionPermissions,
  tableSelectionPermissions,
} from "../../../packages/contracts/src/table-permissions";
import type { SelectionField } from "../../../packages/contracts/src/selection-layout";

// 按 (userId, tableId) 复用的表格工作区 QueryClient 缓存池：
// 让「商品档案」与「经营决策」以及跨页签来回切换时共享已同步的商品与决策缓存，避免切页清零重拉全部记录。
const scopedQueryClients = new Map<string, QueryClient>();
const MAX_SCOPED_CLIENTS = 12;

function getScopedQueryClient(userId: string | number | undefined, tableId: string): QueryClient {
  const cacheKey = `${userId ?? "anon"}:${tableId}`;
  const existing = scopedQueryClients.get(cacheKey);
  if (existing) {
    scopedQueryClients.delete(cacheKey);
    scopedQueryClients.set(cacheKey, existing);
    return existing;
  }
  const created = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 15000, gcTime: 10 * 60 * 1000 },
      mutations: { retry: false },
    },
  });
  scopedQueryClients.set(cacheKey, created);
  while (scopedQueryClients.size > MAX_SCOPED_CLIENTS) {
    const oldestKey = scopedQueryClients.keys().next().value;
    if (oldestKey === undefined) break;
    scopedQueryClients.get(oldestKey)?.clear();
    scopedQueryClients.delete(oldestKey);
  }
  return created;
}

/** 退出登录或切换账号时清空全部表格工作区缓存，防止跨账号残留。 */
export function clearSelectionWorkspaceCache() {
  for (const client of scopedQueryClients.values()) {
    client.clear();
  }
  scopedQueryClients.clear();
}

type Workspace = {
  tableId?: string;
  title?: string;
  blankLayout?: boolean;
  emptyLayout?: boolean;
  archive?: boolean;
  defaultColumns?: SelectionField[];
  archiveReferences?: Record<
    string,
    { id: string; name: string; status: string; hasChildren?: boolean }[]
  >;
  api: typeof api;
  queryClient: QueryClient;
  storageKey: (key: string) => string;
};
const defaultWorkspace: Workspace = {
  api,
  queryClient,
  storageKey: (key) => key,
};
const WorkspaceContext = createContext(defaultWorkspace);
export const useSelectionWorkspace = () => useContext(WorkspaceContext);
export function SelectionWorkspace({
  tableId,
  title,
  blankLayout = false,
  emptyLayout = false,
  layoutGeneration = 0,
  archive = false,
  defaultColumns,
  archiveReferences,
  canEdit,
  canManage,
  children,
}: {
  tableId?: string;
  title?: string;
  blankLayout?: boolean;
  emptyLayout?: boolean;
  layoutGeneration?: number;
  archive?: boolean;
  defaultColumns?: SelectionField[];
  archiveReferences?: Workspace["archiveReferences"];
  canEdit?: boolean;
  canManage?: boolean;
  children: ReactNode;
}) {
  const user = useUser();
  const scopedUser = useMemo(
    () =>
      tableId
        ? {
            ...user,
            selectionWorkspaceScoped:true,
            permissions: [
              ...(archive ? archiveSelectionPermissions(user.permissions) : tableSelectionPermissions(user.permissions)).filter(permission=>!["selection.manage","selection.protect"].includes(permission)),
              ...(canEdit ? ["selection.manage"] : []),...(canManage ? ["selection.protect"] : [])],
          }
        : user,
    [tableId, archive, user,canEdit,canManage],
  );
  const client = useMemo(
    () => (tableId ? getScopedQueryClient(user?.id, tableId) : queryClient),
    [tableId, user?.id],
  );
  const workspace = useMemo<Workspace>(
    () => ({
      tableId,
      title,
      blankLayout,
      emptyLayout,
      archive,
      defaultColumns,
      archiveReferences,
      queryClient: client,
      api: (path, ...args) =>
        api(
          tableId
            ? `${path}${path.includes("?") ? "&" : "?"}tableId=${encodeURIComponent(tableId)}`
            : path,
          ...args,
        ),
      storageKey: (key) =>
        tableId
          ? `project-table:${tableId}:${layoutGeneration > 0 ? `generation:${layoutGeneration}:` : ""}${key}`
          : key,
    }),
    [
      tableId,
      title,
      blankLayout,
      emptyLayout,
      layoutGeneration,
      archive,
      defaultColumns,
      archiveReferences,
      client,
    ],
  );
  return (
    <WorkspaceContext.Provider value={workspace}>
      <UserContext.Provider value={scopedUser}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </UserContext.Provider>
    </WorkspaceContext.Provider>
  );
}
