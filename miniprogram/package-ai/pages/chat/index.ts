import { requireLogin } from "../../../utils/navigation";
import { voiceEntryEnabled } from "../../../config/env";
Page({
  data: { source: "", reference: "", enabled: false },
  onLoad(options) {
    if (!voiceEntryEnabled()) {
      wx.showToast({ title: "助手暂未开放", icon: "none" });
      wx.navigateBack();
      return;
    }
    this.setData({
      source: options.type || "",
      reference: options.id || "",
      enabled: requireLogin(),
    });
  },
  orderChanged() {
    this.getOpenerEventChannel?.()?.emit?.("orderChanged");
  },
});
