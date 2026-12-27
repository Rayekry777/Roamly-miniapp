import { requireLogin } from "../../utils/navigation";
import { voiceEntryEnabled } from "../../config/env";

Component({
  properties: {
    type: { type: String, value: "" },
    target: { type: String, value: "" },
    label: { type: String, value: "问问 Roamly" },
    hint: { type: String, value: "找好店、比套餐、查订单" },
  },
  data: { enabled: voiceEntryEnabled() },
  methods: {
    open() {
      const { type, target } = this.data;
      const url =
        "/package-ai/pages/chat/index" +
        (target && type
          ? "?type=" + type + "&id=" + encodeURIComponent(target)
          : "");
      if (requireLogin(url))
        wx.navigateTo({
          url,
          events: { orderChanged: () => this.triggerEvent("refresh") },
        });
    },
  },
});
