import { requireLogin } from "../../utils/navigation";
import { session } from "../../utils/session";
import { voiceEntryEnabled } from "../../config/env";
import { observeAssistantStatus } from "../../store/assistant-lifecycle";
const subscriptions = new WeakMap<object, () => void>();
Component({
  lifetimes: {
    attached() {
      subscriptions.set(
        this,
        observeAssistantStatus((status) => this.setData({ status })),
      );
    },
    detached() {
      subscriptions.get(this)?.();
      subscriptions.delete(this);
    },
  },
  properties: {
    type: { type: String, value: "" },
    target: { type: String, value: "" },
    contextTitle: { type: String, value: "" },
    label: { type: String, value: "问问 Roamly" },
    hint: { type: String, value: "找好店、比套餐、查订单" },
    disabled: Boolean,
  },
  data: {
    status: "",
    enabled: voiceEntryEnabled(),
    opened: false,
    openedTarget: "",
    openedTitle: "",
    openedType: "",
    navigating: false,
    returnTo: "",
    showSheet: false,
  },
  pageLifetimes: {
    show() {
      const { returnTo, type, target } = this.data;
      if (!returnTo) return;
      this.setData({ returnTo: "" });
      if (!session.getToken() || this.data.disabled) return;
      if (type && returnTo !== type + ":" + target) return;
      this.show();
    },
  },
  observers: {
    "disabled,target"(disabled: boolean, target: string) {
      if (
        this.data.opened &&
        (disabled || (this.data.type && target !== this.data.openedTarget))
      )
        this.close();
    },
  },
  methods: {
    open() {
      const { type, target, enabled, disabled, opened } = this.data;
      if (!enabled || disabled || opened || this.data.navigating) return;
      if (type) {
        this.openSheet(type, target, this.data.contextTitle);
        return;
      }
      const url = "/package-ai/pages/chat/index";
      if (!requireLogin(url)) return;
      this.setData({ navigating: true });
      wx.navigateTo({
        url,
        events: { orderChanged: () => this.refresh() },
        complete: () => this.setData({ navigating: false }),
      });
    },
    // 由常驻入口持有对话，推荐列表刷新或登录返回时仍沿用点选的门店。
    openSheet(type: string, target: string, title: string) {
      const { enabled, disabled, opened, navigating, returnTo } = this.data;
      if (!enabled || disabled || opened || navigating || returnTo) return;
      if (!target && type !== "VOUCHER") {
        wx.showToast({ title: "请等待详情加载", icon: "none" });
        return;
      }
      const signedIn = requireLogin("assistant:return");
      this.setData({
        openedType: type,
        openedTarget: target,
        openedTitle: title,
        returnTo: signedIn ? "" : type + ":" + target,
      });
      if (signedIn) this.show();
    },
    show() {
      this.triggerEvent("visibility", { visible: true });
      this.setData({ opened: true, showSheet: true });
    },
    refresh() {
      this.triggerEvent("refresh");
    },
    close() {
      this.setData({ showSheet: false });
    },
    removed() {
      this.triggerEvent("visibility", { visible: false });
      this.setData({
        opened: false,
        showSheet: false,
        openedType: "",
        openedTarget: "",
        openedTitle: "",
      });
    },
  },
});
