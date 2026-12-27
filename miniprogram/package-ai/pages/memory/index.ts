import {
  clearMemory,
  memories,
  removeMemory,
  setLearning,
  updateMemory,
  type Memories,
} from "../../../services/assistant-profile";
import { session } from "../../../utils/session";
import { ApiError } from "../../../utils/request";

const empty: Memories = { version: 0, learningEnabled: false, items: [] };
function showProfile(profile: Memories) {
  return {
    ...profile,
    items: profile.items.map((item) => ({
      ...item,
      date: item.updatedAt?.slice(0, 10) || "",
    })),
  };
}
function confirmDelete(all: boolean, label = "") {
  return new Promise<boolean>((resolve) =>
    wx.showModal({
      title: all ? "清空全部记忆？" : "删除这条记忆？",
      content:
        (all
          ? "助手将忘记目前记录的全部偏好。"
          : "助手将忘记“" + label + "”。") +
        "订单、点评和收藏不受影响。如需停止记录新偏好，请暂停学习。",
      confirmText: all ? "清空" : "删除",
      confirmColor: "#bd382e",
      success: (res) => resolve(res.confirm),
      fail: () => resolve(false),
    }),
  );
}
Page({
  data: {
    profile: empty,
    busy: false,
    loaded: false,
    error: "",
    editing: "",
    draft: "",
  },
  token: "",
  destroyed: false,
  onLoad() {
    this.token = session.getToken();
    void this.refresh();
  },
  onShow() {
    if (!this.current()) {
      this.setData({ profile: empty, loaded: false, editing: "", draft: "" });
      wx.navigateBack();
    }
  },
  onUnload() {
    this.destroyed = true;
  },
  current() {
    return !this.destroyed && !!this.token && this.token === session.getToken();
  },
  refresh() {
    return this.run(memories);
  },
  async run(action: () => Promise<Memories>) {
    if (this.data.busy || !this.current()) return;
    this.setData({ busy: true, error: "" });
    try {
      const profile = await action();
      if (this.current())
        this.setData({
          profile: showProfile(profile),
          loaded: true,
          editing: "",
          draft: "",
        });
    } catch (e) {
      if (!this.current()) return;
      if (e instanceof ApiError && e.statusCode === 409) {
        this.setData({
          profile: empty,
          loaded: false,
          editing: "",
          draft: "",
          error: "记忆已更新，请核对后再操作。",
        });
        try {
          const profile = await memories();
          if (this.current())
            this.setData({ profile: showProfile(profile), loaded: true });
        } catch {
          if (this.current())
            this.setData({ error: "记忆已更新，请重新加载。" });
        }
      } else
        this.setData({
          error: e instanceof Error ? e.message : "网络异常，请稍后重试",
        });
    } finally {
      if (this.current()) this.setData({ busy: false });
    }
  },
  toggleLearning() {
    const { version, learningEnabled } = this.data.profile;
    void this.run(() => setLearning(version, !learningEnabled));
  },
  edit(e: WechatMiniprogram.TouchEvent) {
    const item = this.data.profile.items.find(
      (x) => x.id === e.currentTarget.dataset.id,
    );
    if (item) this.setData({ editing: item.id, draft: item.value });
  },
  choose(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const item = this.data.profile.items.find(
      (x) => x.id === this.data.editing,
    );
    const draft = item?.options[Number(e.detail.value)];
    if (draft) this.setData({ draft });
  },
  input(e: WechatMiniprogram.Input) {
    this.setData({ draft: e.detail.value });
  },
  cancel() {
    this.setData({ editing: "", draft: "" });
  },
  save() {
    const { profile, editing, draft } = this.data;
    const item = profile.items.find((x) => x.id === editing);
    const value = draft.trim();
    if (
      !item ||
      !value ||
      (item.options.length && !item.options.includes(value))
    )
      return;
    void this.run(() => updateMemory(editing, profile.version, value));
  },
  async remove(e: WechatMiniprogram.TouchEvent) {
    const { items, version } = this.data.profile;
    const item = items.find((x) => x.id === e.currentTarget.dataset.id);
    if (item && (await confirmDelete(false, item.label)))
      await this.run(() => removeMemory(item.id, version));
  },
  async clear() {
    const { version } = this.data.profile;
    if (await confirmDelete(true)) await this.run(() => clearMemory(version));
  },
});
