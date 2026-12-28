import {
  activeBackend,
  detectBackends,
  developmentStorageKey,
  rememberBackend,
  voiceEntryEnabled,
  type Backend,
} from "../../config/env";
import { authStore } from "../../store/auth";
import { signOut } from "../../services/auth";
import { timings, latestMode } from "../../store/turn-metrics";
Page({
  data: {
    enabled: false,
    target: "",
    active: "",
    rows: [] as Awaited<ReturnType<typeof detectBackends>>,
    mode: latestMode(),
    metrics: timings(),
    busy: false,
  },
  onShow() {
    if (!voiceEntryEnabled()) {
      wx.switchTab({ url: "/pages/me/index" });
      return;
    }
    this.setData({
      enabled: true,
      active: activeBackend(),
      mode: latestMode(),
      metrics: timings(),
    });
    void this.refresh();
  },
  async refresh() {
    if (this.data.busy || !voiceEntryEnabled()) return;
    this.setData({ busy: true });
    try {
      this.setData({ rows: await detectBackends() });
    } finally {
      this.setData({ busy: false });
    }
  },
  choose(event: WechatMiniprogram.TouchEvent) {
    const code = event.currentTarget.dataset.code as Backend;
    if (
      !voiceEntryEnabled() ||
      this.data.busy ||
      code === activeBackend() ||
      !this.data.rows.some((r) => r.code === code && r.online)
    )
      return;
    this.setData({ target: code });
  },
  dismiss() {
    this.setData({ target: "" });
  },
  async confirmSwitch() {
    const code = this.data.target as Backend;
    if (
      !voiceEntryEnabled() ||
      this.data.busy ||
      !["cloud", "mono"].includes(code) ||
      code === activeBackend()
    )
      return;
    this.setData({ busy: true });
    try {
      if (!(await detectBackends()).some((r) => r.code === code && r.online))
        throw new Error();
      if (authStore.isLoggedIn()) await signOut();
      else authStore.clear();
      rememberBackend(code);
      wx.removeStorageSync(developmentStorageKey("roamly_wx_token_v1", code));
      wx.removeStorageSync(developmentStorageKey("roamly_local_owner", code));
      wx.restartMiniProgram({
        path: "/pages/home/index",
        fail: () =>
          wx.showToast({ title: "已保存，请重新编译小程序", icon: "none" }),
      });
    } catch {
      wx.showToast({ title: "切换未完成，请刷新检查", icon: "none" });
    } finally {
      this.setData({ busy: false });
    }
  },
});
