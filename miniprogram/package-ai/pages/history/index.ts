import {
  listConversations,
  renameConversation,
  deleteConversation,
  type Conversation,
} from "../../../services/assistant";
import { getAssistant } from "../../../store/assistant";
import { requireLogin } from "../../../utils/navigation";
import { session } from "../../../utils/session";
import { ApiError } from "../../../utils/request";
const city = (code: string) =>
  ({ "330100": "杭州", "610100": "西安", "630100": "西宁" })[code] || code;
const row = (item: Conversation) => ({
  ...item,
  city: city(item.cityCode),
  updated: item.updatedAt?.slice(0, 10) || "",
  expires: item.expiresAt?.slice(0, 10) || "",
});
Page({
  data: {
    items: [] as ReturnType<typeof row>[],
    error: "",
    busy: false,
    cursor: "",
    editId: "",
    draft: "",
  },
  token: "",
  destroyed: false,
  fromPanel: false,
  onLoad(options) {
    this.fromPanel = options.from === "panel";
    if (!requireLogin()) return;
    this.token = session.getToken();
    void this.load(true);
  },
  onShow() {
    if (!this.current()) {
      this.setData({ items: [], draft: "", editId: "" });
      if (this.token) wx.navigateBack();
    }
  },
  onUnload() {
    this.destroyed = true;
  },
  onReachBottom() {
    if (this.data.cursor) void this.load(false);
  },
  onPullDownRefresh() {
    void this.load(true).finally(() => wx.stopPullDownRefresh());
  },
  current() {
    return !!this.token && !this.destroyed && this.token === session.getToken();
  },
  retry() {
    void this.load(!this.data.cursor);
  },
  async load(reset: boolean) {
    if (!this.current() || this.data.busy) return;
    this.setData({ busy: true, error: "" });
    try {
      const page = await listConversations(
        reset ? undefined : this.data.cursor,
      );
      if (!this.current()) return;
      const map = new Map(
        (reset ? [] : this.data.items).map((c) => [c.conversationId, c]),
      );
      for (const c of page.items) map.set(c.conversationId, row(c));
      this.setData({
        items: [...map.values()],
        cursor: page.nextCursor || "",
        editId: "",
        draft: "",
      });
    } catch (e) {
      if (this.current())
        this.setData({ error: e instanceof Error ? e.message : "加载失败" });
    } finally {
      if (this.current()) this.setData({ busy: false });
    }
  },
  async tap(e: WechatMiniprogram.TouchEvent) {
    const { id, op } = e.currentTarget.dataset;
    const item = this.data.items.find((i) => i.conversationId === id);
    if (!item || this.data.busy || !this.current()) return;
    if (op === "open") {
      const bot = getAssistant();
      if (bot.data.checking) {
        wx.showToast({ title: "请先核对提交结果", icon: "none" });
        return;
      }
      if (
        (bot.data.draft || bot.data.pendingTurn || bot.data.currentAction) &&
        bot.conversation?.conversationId !== id
      ) {
        const answer = await wx.showModal({
          title: "切换对话？",
          content: "会关闭当前回答和确认卡，并清空未发送的草稿。",
          confirmText: "切换",
        });
        if (!answer.confirm || !this.current()) return;
      }
      bot.selectHistory(id);
      if (this.fromPanel && getCurrentPages().length > 1) wx.navigateBack();
      else wx.redirectTo({ url: "/package-ai/pages/chat/index" });
      return;
    }
    if (op === "edit") {
      this.setData({ editId: id, draft: item.title });
      return;
    }
    if (op === "cancel") {
      this.setData({ editId: "", draft: "" });
      return;
    }
    if (op === "delete") {
      const answer = await wx.showModal({
        title: "删除这段对话？",
        content:
          "所有设备都将无法再查看或继续这段对话。不会删除已生成的订单和助手记忆。",
        confirmText: "删除",
        confirmColor: "#b32f2a",
      });
      if (!answer.confirm || !this.current()) return;
    }
    if (op !== "save" && op !== "delete") return;
    const title = this.data.draft.trim();
    if (op === "save" && (!title || title.length > 60)) return;
    this.setData({ busy: true, error: "" });
    try {
      const updated =
        op === "save" ? await renameConversation(item, title) : undefined;
      if (op === "delete") await deleteConversation(item);
      if (!this.current()) return;
      const bot = getAssistant();
      if (bot.conversation?.conversationId === id) {
        if (updated) {
          bot.conversation = updated;
          bot.setData({ title: updated.title });
        } else bot.forget();
      }
      this.setData({
        items: updated
          ? [row(updated), ...this.data.items.filter((c) => c !== item)]
          : this.data.items.filter((c) => c !== item),
        editId: "",
        draft: "",
      });
    } catch (e) {
      if (!this.current()) return;
      if (
        e instanceof ApiError &&
        (e.statusCode === 409 || e.statusCode === 404)
      ) {
        this.setData({ busy: false });
        await this.load(true);
        wx.showToast({ title: "对话已变化，请重新核对", icon: "none" });
      } else
        this.setData({ error: e instanceof Error ? e.message : "操作失败" });
    } finally {
      if (this.current()) this.setData({ busy: false });
    }
  },
  edit(e: WechatMiniprogram.Input) {
    this.setData({ draft: e.detail.value });
  },
});
