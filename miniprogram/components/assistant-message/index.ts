import type { Bubble } from "../../store/assistant";
Component({
  properties: { item: { type: Object, value: {} as Bubble }, action: String },
  methods: {
    tap(e: WechatMiniprogram.TouchEvent) {
      const { op, index } = e.currentTarget.dataset;
      const msg = this.data.item as Bubble;
      const c = msg.cards?.[Number(index)];
      if (op === "confirm") {
        if (c?.actionId && c.actionId === this.data.action)
          this.triggerEvent("inputaction", {
            action: "confirm",
            id: c.actionId,
          });
      } else if (op === "map") {
        if (c?.target)
          this.triggerEvent("inputaction", {
            action: "map",
            id: msg.id,
            index,
          });
      } else {
        const url = op === "order" ? msg.orderUrl : c?.url;
        if (url) this.triggerEvent("inputaction", { action: "open", url });
      }
    },
  },
});
