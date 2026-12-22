import { useEffect, useMemo, useState } from "react";
import {
  App,
  Button,
  Card,
  Empty,
  Image,
  Input,
  Modal,
  Segmented,
  Space,
  Tag,
} from "antd";
import {
  DownloadOutlined,
  FolderOpenOutlined,
  StarFilled,
  StarOutlined,
} from "@ant-design/icons";
import {
  assetPreviewUrl,
  assetThumbUrl,
  assetUrl,
  studioApi,
  type Item,
} from "./api.js";
import { Media } from "./components.js";
import {
  groupWorksByProject,
  isImageFile,
  isVideoFile,
  shortItemTitle,
  workCategory,
  workPrimaryFile,
  type WorkProjectGroup,
} from "./works-grouping.js";

export { groupWorksByProject, type WorkProjectGroup };

const PAGE_SIZE = 24;

export function WorksGallery({
  works,
  allProjects,
  filter,
  setFilter,
  search,
  setSearch,
  trash,
  setTrash,
  reload,
  openProject,
  onWorkAction,
}: {
  works: Item[];
  allProjects: Item[];
  filter: string;
  setFilter: (value: string) => void;
  search: string;
  setSearch: (value: string) => void;
  trash: boolean;
  setTrash: (value: boolean) => void;
  reload: () => Promise<void>;
  openProject: (kind: string, id: string) => void;
  onWorkAction: (work: Item, action: string) => Promise<void>;
}) {
  const { message, modal } = App.useApp();
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [activeGroupKey, setActiveGroupKey] = useState<string | null>(null);
  const [modalFilter, setModalFilter] = useState("all");
  const [busyKey, setBusyKey] = useState("");

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [filter, search, trash]);

  const projectsIndex = useMemo(() => {
    const map = new Map<string, Item>();
    for (const p of allProjects) {
      if (p?.id) map.set(String(p.id), p);
    }
    return map;
  }, [allProjects]);

  const groups = useMemo(
    () => groupWorksByProject(works, { filter, search, trash, projectsIndex }),
    [works, filter, search, trash, projectsIndex],
  );

  const totalWorksCount = useMemo(
    () => groups.reduce((sum, g) => sum + g.totalCount, 0),
    [groups],
  );

  const visibleGroups = useMemo(
    () => groups.slice(0, visibleCount),
    [groups, visibleCount],
  );

  const activeGroup = useMemo(
    () => groups.find((g) => g.groupKey === activeGroupKey) || null,
    [groups, activeGroupKey],
  );

  const modalItems = useMemo(() => {
    if (!activeGroup) return [];
    if (modalFilter === "all") return activeGroup.items;
    return activeGroup.items.filter((item) => workCategory(item) === modalFilter);
  }, [activeGroup, modalFilter]);

  const batchAction = async (
    group: WorkProjectGroup,
    action: "favorite" | "unfavorite" | "trash" | "restore",
  ) => {
    const ids = group.items.map((item) => String(item.id));
    if (!ids.length) return;
    setBusyKey(`${group.groupKey}:${action}`);
    try {
      await studioApi("/works/batch", "POST", { ids, action });
      if (action === "trash" && activeGroupKey === group.groupKey) {
        setActiveGroupKey(null);
      }
      await reload();
    } catch (e: any) {
      message.error(e.message || "操作失败");
    } finally {
      setBusyKey("");
    }
  };

  const confirmTrashGroup = (group: WorkProjectGroup) => {
    if (group.totalCount <= 1) {
      void batchAction(group, "trash");
      return;
    }
    modal.confirm({
      title: `移入回收站`,
      content: `确认将「${group.title}」的 ${group.totalCount} 个作品一并移入回收站吗？后续可在回收站恢复。`,
      okText: "确认移入",
      okButtonProps: { danger: true },
      onOk: () => batchAction(group, "trash"),
    });
  };

  const isDetailProject = (group: WorkProjectGroup) =>
    group.openKind === "detail" ||
    group.detailCount > 0 ||
    group.mainImageCount > 0;

  return (
    <>
      <div className="aigc-section-heading">
        <Space wrap size={12}>
          <Segmented
            value={filter}
            onChange={(val) => setFilter(String(val))}
            options={[
              { value: "all", label: "全部作品" },
              { value: "video", label: "短视频" },
              { value: "detail_page", label: "详情页" },
              { value: "main_image", label: "主图" },
              { value: "digital_human", label: "数字人" },
            ]}
          />
          {groups.length > 0 && (
            <span className="aigc-work-summary-count">
              共 {groups.length} 个项目 · {totalWorksCount} 个作品
            </span>
          )}
        </Space>
        <Space>
          <Input.Search
            placeholder="搜索项目或作品"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            allowClear
          />
          <Button
            type={trash ? "primary" : "text"}
            onClick={() => setTrash(!trash)}
          >
            回收站
          </Button>
        </Space>
      </div>

      {!groups.length ? (
        <Empty
          className="aigc-empty"
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={trash ? "回收站暂无作品" : "完成的创作会按项目自动归档到这里"}
        />
      ) : (
        <>
          <div className="aigc-project-grid">
            {visibleGroups.map((group) => {
              const singleVideoWork =
                group.totalCount === 1 &&
                (!group.items[0].category || group.items[0].category === "video");
              const favAction = group.allFavorited ? "unfavorite" : "favorite";
              const formattedDate = group.updatedAt
                ? new Date(group.updatedAt).toLocaleDateString()
                : "";
              return (
                <Card
                  key={group.groupKey}
                  className="aigc-work-card"
                  cover={
                    <button
                      type="button"
                      className="aigc-work-cover"
                      onClick={() => {
                        setModalFilter("all");
                        setActiveGroupKey(group.groupKey);
                      }}
                      aria-label={`预览 ${group.title}`}
                    >
                      <Media compact file={group.cover} />
                      <span className="aigc-work-badge-cat">
                        {group.categoryLabel}
                      </span>
                      {group.totalCount > 1 && (
                        <span className="aigc-work-badge-count">
                          共 {group.totalCount} {group.hasVideo && !isDetailProject(group) ? "个成片" : "张"}
                        </span>
                      )}
                    </button>
                  }
                >
                  <h3 title={group.title}>{group.title}</h3>
                  <div className="aigc-work-meta">
                    <span>{group.summaryText}</span>
                    {formattedDate && <span>{formattedDate}</span>}
                  </div>
                  <Space wrap size={6}>
                    <Button
                      size="small"
                      onClick={() => {
                        setModalFilter("all");
                        setActiveGroupKey(group.groupKey);
                      }}
                    >
                      {group.totalCount > 1 ? `查看全部 (${group.totalCount})` : "预览"}
                    </Button>
                    {!trash && group.canOpenProject && group.openKind && group.projectId && (
                      <Button
                        size="small"
                        type="text"
                        icon={<FolderOpenOutlined />}
                        onClick={() => openProject(group.openKind!, group.projectId!)}
                      >
                        打开项目
                      </Button>
                    )}
                    <Button
                      size="small"
                      type="text"
                      loading={busyKey === `${group.groupKey}:${favAction}`}
                      icon={group.allFavorited ? <StarFilled /> : <StarOutlined />}
                      onClick={() => void batchAction(group, favAction)}
                    >
                      {group.allFavorited ? "已收藏" : "收藏"}
                    </Button>
                    {!trash && singleVideoWork && (
                      <Button
                        size="small"
                        onClick={() => void onWorkAction(group.items[0], "same-style")}
                      >
                        制作同款
                      </Button>
                    )}
                    <Button
                      size="small"
                      type="text"
                      loading={
                        busyKey === `${group.groupKey}:${trash ? "restore" : "trash"}`
                      }
                      onClick={() =>
                        trash
                          ? void batchAction(group, "restore")
                          : confirmTrashGroup(group)
                      }
                    >
                      {trash ? "恢复" : "移入回收站"}
                    </Button>
                  </Space>
                </Card>
              );
            })}
          </div>

          {groups.length > visibleCount && (
            <div className="aigc-work-load-more">
              <Button onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}>
                加载更多（剩余 {groups.length - visibleCount} 个项目）
              </Button>
            </div>
          )}
        </>
      )}

      <Modal
        title={
          activeGroup ? (
            <Space size={10} wrap>
              <span>{activeGroup.title}</span>
              <Tag>{activeGroup.summaryText}</Tag>
            </Space>
          ) : (
            "作品预览"
          )
        }
        open={Boolean(activeGroup)}
        onCancel={() => setActiveGroupKey(null)}
        footer={null}
        width={1040}
        destroyOnHidden
      >
        {activeGroup && (
          <div className="aigc-work-modal">
            <div className="aigc-work-modal-toolbar">
              {activeGroup.detailCount > 0 && activeGroup.mainImageCount > 0 ? (
                <Segmented
                  size="small"
                  value={modalFilter}
                  onChange={(val) => setModalFilter(String(val))}
                  options={[
                    { value: "all", label: `全部 (${activeGroup.totalCount})` },
                    { value: "detail_page", label: `详情页 (${activeGroup.detailCount})` },
                    { value: "main_image", label: `主图 (${activeGroup.mainImageCount})` },
                  ]}
                />
              ) : (
                <span className="aigc-muted">
                  点击任意图片可进入高清大图幻灯片浏览
                </span>
              )}
              <Space wrap size={8}>
                {!trash &&
                  activeGroup.canOpenProject &&
                  activeGroup.openKind &&
                  activeGroup.projectId && (
                    <Button
                      size="small"
                      icon={<FolderOpenOutlined />}
                      onClick={() => {
                        setActiveGroupKey(null);
                        openProject(activeGroup.openKind!, activeGroup.projectId!);
                      }}
                    >
                      进入项目编辑
                    </Button>
                  )}
                {!trash &&
                  activeGroup.openKind === "detail" &&
                  activeGroup.projectId && (
                    <Button
                      size="small"
                      type="primary"
                      icon={<DownloadOutlined />}
                      href={`/api/v1/aigc/detail-projects/${encodeURIComponent(activeGroup.projectId)}/export-zip`}
                      download
                    >
                      打包导出 ZIP
                    </Button>
                  )}
              </Space>
            </div>

            {modalItems.length === 1 ? (
              <Space orientation="vertical" style={{ width: "100%" }} size={12}>
                {[
                  ...(modalItems[0].images || []),
                  ...(modalItems[0].videos || []),
                ].map((file: Item) => (
                  <div key={file.path} className="aigc-work-modal-single">
                    <Media file={file} preferPreview />
                    <div className="aigc-work-modal-single-actions">
                      <a href={assetUrl(file.path, true)}>
                        <DownloadOutlined /> 下载原件 {file.name}
                      </a>
                    </div>
                  </div>
                ))}
              </Space>
            ) : (
              <Image.PreviewGroup>
                <div className="aigc-work-modal-grid">
                  {modalItems.map((item) => {
                    const file = workPrimaryFile(item);
                    const label = shortItemTitle(item, activeGroup.title);
                    const isImg = isImageFile(file);
                    const isVid = isVideoFile(file);
                    return (
                      <div key={item.id} className="aigc-work-modal-item">
                        <div className="aigc-work-modal-thumb">
                          {file?.path && isImg ? (
                            <Image
                              src={assetThumbUrl(file.path)}
                              preview={{ src: assetPreviewUrl(file.path) }}
                              alt={label}
                              loading="lazy"
                              decoding="async"
                              className="aigc-work-modal-img"
                            />
                          ) : file?.path && isVid ? (
                            <video
                              controls
                              preload="metadata"
                              poster={assetThumbUrl(file.path)}
                              src={assetUrl(file.path)}
                              className="aigc-work-modal-video"
                            />
                          ) : (
                            <Media compact file={file} />
                          )}
                        </div>
                        <div className="aigc-work-modal-caption">
                          <div className="aigc-work-modal-title" title={label}>
                            {label}
                          </div>
                          <Space size={4} wrap>
                            <Button
                              size="small"
                              type="text"
                              icon={
                                item.favorite ? <StarFilled /> : <StarOutlined />
                              }
                              aria-label={item.favorite ? "取消收藏" : "收藏"}
                              onClick={() => void onWorkAction(item, "favorite")}
                            />
                            {file?.path && (
                              <Button
                                size="small"
                                type="text"
                                icon={<DownloadOutlined />}
                                href={assetUrl(file.path, true)}
                                aria-label="下载原图"
                                title="下载原图"
                              />
                            )}
                            <Button
                              size="small"
                              type="text"
                              onClick={() =>
                                void onWorkAction(item, trash ? "restore" : "trash")
                              }
                            >
                              {trash ? "恢复" : "移除"}
                            </Button>
                          </Space>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Image.PreviewGroup>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
