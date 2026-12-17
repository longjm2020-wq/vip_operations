import { useEffect, useRef, useState } from "react";
import { App, Avatar, Button, Dropdown, Modal, Switch } from "antd";
import {
  CheckOutlined,
  CloseOutlined,
  DownOutlined,
  LogoutOutlined,
  MoonOutlined,
  PictureOutlined,
  ReloadOutlined,
  RobotOutlined,
  SunOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { api, queryClient } from "./api";
import { useAppearance } from "./appearance";
import {
  readCompanionVisible,
  subscribeCompanionVisible,
  writeCompanionVisible,
} from "./companion-visibility";
import { Row, UserRoles } from "./shared";
import { prepareUpload, readUpload } from "./upload-file";
import {
  WORKSPACE_BACKDROP_THEMES,
  clearCustomWorkspaceBackdrop,
  readCustomWorkspaceBackdrop,
  readWorkspaceBackdropId,
  saveCustomWorkspaceBackdropFile,
  subscribeWorkspaceBackdrop,
  writeWorkspaceBackdropId,
  type WorkspaceBackdropThemeId,
} from "./workspace-backdrop-themes";

export function AccountMenu({
  user,
  onLogout,
  avatarOnly = false,
}: {
  user: Row;
  onLogout: () => Promise<void>;
  avatarOnly?: boolean;
}) {
  const { message } = App.useApp();
  const appearance = useAppearance();
  const [editing, setEditing] = useState(false),
    [busy, setBusy] = useState(false);
  const [backdropBusy, setBackdropBusy] = useState(false);
  const backdropFileRef = useRef<HTMLInputElement>(null);
  const [backdropId, setBackdropId] = useState<WorkspaceBackdropThemeId>(() =>
    readWorkspaceBackdropId(),
  );
  const [customBackdropSrc, setCustomBackdropSrc] = useState<string | null>(() =>
    readCustomWorkspaceBackdrop(),
  );
  const [companionVisible, setCompanionVisible] = useState<boolean>(() =>
    readCompanionVisible(),
  );
  useEffect(() => {
    const sync = (nextId: WorkspaceBackdropThemeId) => {
      setBackdropId(nextId);
      setCustomBackdropSrc(readCustomWorkspaceBackdrop());
    };
    // 首次加载时，账号绑定可能在菜单订阅前就已完成。
    sync(readWorkspaceBackdropId());
    return subscribeWorkspaceBackdrop(sync);
  }, []);
  useEffect(() => subscribeCompanionVisible(setCompanionVisible), []);
  const chooseBackdropFile = async (file?: File) => {
    if (!file || backdropBusy) return;
    setBackdropBusy(true);
    try {
      const saved = await saveCustomWorkspaceBackdropFile(file);
      setCustomBackdropSrc(saved.src);
      setBackdropId(saved.id);
      message.success("界面背景已更新");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBackdropBusy(false);
    }
  };
  const [preview, setPreview] = useState<{
    data: string;
    type: string;
    key: string;
  }>();
  const name = user.displayName || user.username || "账号";
  const src = user.avatarId
    ? `/api/v1/auth/avatar?v=${encodeURIComponent(user.avatarId)}`
    : undefined;
  const choose = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
        throw new Error("请选择 JPG、PNG 或 WebP 图片");
      const bitmap = await createImageBitmap(file);
      try {
        const side = Math.min(bitmap.width, bitmap.height);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = Math.min(512, side);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("当前浏览器不支持图片处理");
        ctx.drawImage(
          bitmap,
          (bitmap.width - side) / 2,
          (bitmap.height - side) / 2,
          side,
          side,
          0,
          0,
          canvas.width,
          canvas.height,
        );
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/webp", 0.9),
        );
        if (!blob) throw new Error("图片处理失败，请换一张图片重试");
        const prepared = await prepareUpload(
          new File(
            [blob],
            blob.type === "image/webp" ? "avatar.webp" : "avatar.png",
            { type: blob.type },
          ),
        );
        setPreview({
          data: await readUpload(prepared),
          type: prepared.type,
          key: crypto.randomUUID(),
        });
      } finally {
        bitmap.close();
      }
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!preview || busy) return;
    setBusy(true);
    try {
      const r = await api(
        "/auth/avatar",
        "POST",
        { type: preview.type, data: preview.data },
        preview.key,
      );
      queryClient.setQueryData(["me"], (old: Row | null | undefined) =>
        old ? { ...old, avatarId: r.data.avatarId } : old,
      );
      void queryClient.invalidateQueries({ queryKey: ["me"] });
      setEditing(false);
      setPreview(undefined);
      message.success("头像已更新");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <input
        ref={backdropFileRef}
        type="file"
        aria-label="上传自定义界面背景"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(event) => {
          void chooseBackdropFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <Dropdown
        trigger={["click"]}
        placement="bottomRight"
        menu={{
          items: [
            { key: "avatar", icon: <PictureOutlined />, label: "更换头像" },
            { type: "divider" },
            {
              key: "logout",
              icon: <LogoutOutlined />,
              label: "退出登录",
              disabled: busy,
            },
          ],
          onClick: async ({ key }) => {
            if (key === "avatar") {
              setPreview(undefined);
              setEditing(true);
              return;
            }
            setBusy(true);
            try {
              await onLogout();
            } catch (e) {
              message.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          },
        }}
        popupRender={(menu) => {
          const activeLabel =
            backdropId === "custom"
              ? "自定义背景"
              : WORKSPACE_BACKDROP_THEMES.find((item) => item.id === backdropId)
                  ?.label;
          return (
            <div className="account-dropdown">
              <div className="account-dropdown-profile">
                <strong>{name}</strong>
                {user.username && user.username !== name && (
                  <small>@{user.username}</small>
                )}
                <UserRoles names={user.roleNames} />
              </div>
              <div
                className="account-backdrop-section"
                role="radiogroup"
                aria-label="界面背景切换"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="account-backdrop-head">
                  <span>界面背景</span>
                  <small>{activeLabel}</small>
                </div>
                <div className="account-backdrop-grid">
                  {WORKSPACE_BACKDROP_THEMES.map((theme) => {
                    const selected = theme.id === backdropId;
                    return (
                      <button
                        key={theme.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        title={theme.description}
                        className={`account-backdrop-card${selected ? " is-selected" : ""}`}
                        onClick={() => {
                          const next = writeWorkspaceBackdropId(theme.id);
                          setBackdropId(next);
                        }}
                      >
                        <img
                          src={theme.src}
                          alt={theme.label}
                          loading="lazy"
                          decoding="async"
                        />
                        <span className="account-backdrop-scrim" aria-hidden="true" />
                        {theme.kind === "dynamic" && (
                          <span className="account-backdrop-badge" aria-hidden="true">
                            动态
                          </span>
                        )}
                        <span className="account-backdrop-label">{theme.label}</span>
                        {selected && (
                          <span className="account-backdrop-check" aria-hidden="true">
                            <CheckOutlined />
                          </span>
                        )}
                      </button>
                    );
                  })}
                  {customBackdropSrc ? (
                    <>
                      <div className="account-backdrop-custom-slot">
                        <button
                          type="button"
                          role="radio"
                          aria-checked={backdropId === "custom"}
                          title="使用已上传的自定义背景"
                          className={`account-backdrop-card${backdropId === "custom" ? " is-selected" : ""}`}
                          onClick={() => {
                            const next = writeWorkspaceBackdropId("custom");
                            setBackdropId(next);
                          }}
                        >
                          <img
                            src={customBackdropSrc}
                            alt="自定义背景"
                            decoding="async"
                          />
                          <span
                            className="account-backdrop-scrim"
                            aria-hidden="true"
                          />
                          <span className="account-backdrop-label">自定义背景</span>
                          {backdropId === "custom" && (
                            <span
                              className="account-backdrop-check"
                              aria-hidden="true"
                            >
                              <CheckOutlined />
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          className="account-backdrop-remove"
                          aria-label="移除自定义背景"
                          title="移除自定义背景"
                          onClick={(event) => {
                            event.stopPropagation();
                            const next = clearCustomWorkspaceBackdrop();
                            setCustomBackdropSrc(null);
                            setBackdropId(next);
                          }}
                        >
                          <CloseOutlined />
                        </button>
                      </div>
                      <button
                        type="button"
                        className="account-backdrop-upload-bar"
                        disabled={backdropBusy}
                        title="重新上传 JPG / PNG / WebP 自定义背景"
                        onClick={() => backdropFileRef.current?.click()}
                      >
                        <UploadOutlined />
                        <span>{backdropBusy ? "处理中…" : "更换自定义背景"}</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="account-backdrop-upload-bar"
                      disabled={backdropBusy}
                      title="上传本地 JPG / PNG / WebP 图片作为全站界面背景"
                      onClick={() => backdropFileRef.current?.click()}
                    >
                      <UploadOutlined />
                      <span>{backdropBusy ? "处理中…" : "上传背景"}</span>
                    </button>
                  )}
                </div>
              </div>
              {!appearance.locked && (
                <div
                  className="account-theme-section"
                  onClick={(event) => event.stopPropagation()}
                >
                  <div className="account-theme-row">
                    <div className="account-companion-meta">
                      <span className="account-companion-title">
                        {appearance.mode === "dark" ? (
                          <MoonOutlined aria-hidden />
                        ) : (
                          <SunOutlined aria-hidden />
                        )}
                        <span>明暗主题</span>
                      </span>
                      <small>
                        {appearance.busy
                          ? "正在同步主题…"
                          : "按账号跨设备同步"}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="account-theme-switch"
                      aria-label={
                        appearance.mode === "dark"
                          ? "切换为亮色主题"
                          : "切换为暗色主题"
                      }
                      disabled={appearance.busy}
                      onClick={appearance.toggle}
                    >
                      <span
                        className={`account-theme-option${appearance.mode === "light" ? " is-active" : ""}`}
                      >
                        <SunOutlined aria-hidden />
                        <span>亮色</span>
                      </span>
                      <span
                        className={`account-theme-option${appearance.mode === "dark" ? " is-active" : ""}`}
                      >
                        <MoonOutlined aria-hidden />
                        <span>暗色</span>
                      </span>
                    </button>
                  </div>
                  {appearance.error && (
                    <div className="theme-error account-theme-error" role="alert">
                      <span>{appearance.error}</span>
                      <Button
                        type="text"
                        size="small"
                        icon={<ReloadOutlined />}
                        onClick={appearance.retry}
                      >
                        重新读取
                      </Button>
                    </div>
                  )}
                </div>
              )}
              <div
                className="account-companion-section"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="account-companion-meta">
                  <span className="account-companion-title">
                    <RobotOutlined aria-hidden />
                    <span>小序形象</span>
                  </span>
                  <small>
                    {companionVisible
                      ? "页面悬浮展示，点击随时对话"
                      : "已隐藏，可从顶栏或工作台唤起"}
                  </small>
                </div>
                <Switch
                  size="small"
                  checked={companionVisible}
                  aria-label="开启或隐藏小序形象"
                  onChange={(checked) => {
                    const next = writeCompanionVisible(checked);
                    setCompanionVisible(next);
                  }}
                />
              </div>
              {menu}
            </div>
          );
        }}
      >
        <Button
          type="text"
          className={`account-menu-trigger${avatarOnly ? " account-menu-trigger--avatar-only" : ""}`}
          aria-label={`账号菜单：${name}`}
          title={avatarOnly ? name : undefined}
          aria-haspopup="menu"
        >
          <Avatar size={28} src={src}>
            {name.slice(0, 1)}
          </Avatar>
          {!avatarOnly && (
            <>
              <span className="account-menu-name">{name}</span>
              <DownOutlined className="account-menu-chevron" />
            </>
          )}
        </Button>
      </Dropdown>
      <Modal
        title="更换头像"
        open={editing}
        width={400}
        okText="保存头像"
        cancelText="取消"
        onOk={save}
        okButtonProps={{ disabled: !preview }}
        confirmLoading={busy}
        cancelButtonProps={{ disabled: busy }}
        closable={!busy}
        maskClosable={!busy}
        keyboard={!busy}
        onCancel={() => {
          if (!busy) {
            setEditing(false);
            setPreview(undefined);
          }
        }}
      >
        <div className="avatar-editor">
          <Avatar size={112} src={preview?.data || src}>
            {name.slice(0, 1)}
          </Avatar>
          <label className="supply-upload">
            {busy ? "处理中…" : "选择图片"}
            <input
              type="file"
              aria-label="选择头像图片"
              accept="image/jpeg,image/png,image/webp"
              disabled={busy}
              onChange={(e) => {
                void choose(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          <p className="secondary">
            支持 JPG、PNG、WebP；居中裁切并压缩至500 KB以下，确认预览后保存。
          </p>
        </div>
      </Modal>
    </>
  );
}
