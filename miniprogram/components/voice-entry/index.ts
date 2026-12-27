import { requireLogin } from "../../utils/navigation";
import { session } from "../../utils/session";
import { voiceEntryEnabled } from "../../config/env";
Component({
  properties: {
    type: { type: String, value: "" },
    target: { type: String, value: "" },
    contextTitle: { type: String, value: "" },
    label: { type: String, value: "问问 Roamly" },
    hint: { type: String, value: "找好店、比套餐、查订单" },
    disabled: Boolean,
    compact: Boolean,
  },
  data: {
    enabled: voiceEntryEnabled(),
    opened: false,
    openedTarget: "",
    returnTo: "",
    showSheet: false,
  },
  pageLifetimes: {
    show() {
      const { returnTo, type, target } = this.data;
      if (!returnTo) return;
      this.setData({ returnTo: "" });
      if (session.getToken() && returnTo === type + ":" + target) this.open();
    },
  },
  observers: {
    "disabled,target"(disabled: boolean, target: string) {
      if (this.data.opened && (disabled || target !== this.data.openedTarget))
        this.close();
    },
  },
  methods: {
    open() {
      const { type, target, enabled, disabled, opened } = this.data;
      if (!enabled || disabled || opened) return;
      if (!type) {
        const url = "/package-ai/pages/chat/index";
        if (requireLogin(url))
          wx.navigateTo({
            url,
            events: { orderChanged: () => this.refresh() },
          });
        return;
      }
      if (!target && type !== "VOUCHER") {
        wx.showToast({ title: "请等待详情加载", icon: "none" });
        return;
      }
      if (!requireLogin("assistant:return")) {
        this.setData({ returnTo: type + ":" + target });
        return;
      }
      this.setData({ opened: true, showSheet: true, openedTarget: target });
    },
    refresh() {
      this.triggerEvent("refresh");
    },
    close() {
      this.setData({ showSheet: false });
    },
    removed() {
      this.setData({ opened: false, showSheet: false });
    },
  },
});
