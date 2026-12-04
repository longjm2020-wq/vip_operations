const ext = globalThis.chrome;

ext.runtime
  .sendMessage({ type: "popup-status" })
  .then((status) => {
    const verEl = document.getElementById("status-version");
    const descEl = document.getElementById("status-desc");
    if (verEl) verEl.textContent = `v${status?.version || "1.0.0"}`;
    if (descEl) {
      const count = status?.activeHostCount || 0;
      descEl.textContent =
        count > 0
          ? `已连接 ${count} 个 XUTI 工作台页面，支持框架内多标签高速浏览与本地网页自动化桥接。`
          : "扩展已就绪。打开 XUTI 工作台右栏「本地浏览器」，即可直接在页面框架内打开外部网站。";
    }
  })
  .catch(() => {});

document.getElementById("open-workspace")?.addEventListener("click", () => {
  void ext.tabs.create({
    url: "https://vip-web-production.up.railway.app/my-workspace",
  });
});
