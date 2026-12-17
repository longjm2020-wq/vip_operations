import { useQuery } from "@tanstack/react-query";
import { Spin } from "antd";
import { api } from "./api";
import { QueryState, useCan, useUser } from "./shared";
import { PermissionAccessNotice } from "./permission-access-notice";
import { SelectionWorkspace } from "./selection-workspace";
import { StyleSelectionsPage } from "./style-selections";

export function ProductArchive() {
  const user = useUser();
  const canRead = useCan("product.read");
  const query = useQuery({
    queryKey: ["product-archive-table", user.id],
    queryFn: async () => (await api("/product-archive-table")).data,
    enabled: canRead,
    staleTime: 60000,
    refetchInterval: 60000,
  });
  if (!canRead) {
    return (
      <PermissionAccessNotice
        title="商品档案"
        description="集中管理商品资料、字段配置与团队协作。"
        permissionLabel="商品档案查看权限"
        backTo="/operations?platform=vip"
        backLabel="返回运营中心"
      />
    );
  }
  if (query.error)
    return <QueryState error={query.error} reload={() => query.refetch()} />;
  if (!query.data) return <Spin />;
  return (
    <SelectionWorkspace
      key={`${query.data.id}:${query.data.layoutGeneration || 0}`}
      tableId={query.data.id}
      title="商品档案"
      archive
      emptyLayout={query.data.initialLayout === "empty"}
      layoutGeneration={query.data.layoutGeneration}
      defaultColumns={query.data.fields}
      archiveReferences={query.data.references}
      canEdit={query.data.canEdit}
      canManage={query.data.canManage}
    >
      <StyleSelectionsPage />
    </SelectionWorkspace>
  );
}
