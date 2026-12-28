Component({
  properties: {
    value: String,
    disabled: Boolean,
    pending: Boolean,
    voice: Boolean,
    recording: Boolean,
    cancelling: Boolean,
    waiting: Boolean,
    transcript: String,
  },
  data: { speak: false, hasText: false },
  observers: {
    value(text: string) {
      const hasText = !!text?.trim();
      if (this.data.hasText !== hasText) this.setData({ hasText });
    },
    voice(available: boolean) {
      if (!available) this.setData({ speak: false });
    },
  },
  methods: {
    resize() {
      this.triggerEvent("inputaction", { action: "resize" });
    },
    edit(e: WechatMiniprogram.Input) {
      this.triggerEvent("inputaction", {
        action: "draft",
        text: e.detail.value,
      });
    },
    send() {
      if (
        this.data.value.trim() &&
        !this.data.disabled &&
        !this.data.waiting &&
        !this.data.recording
      )
        this.triggerEvent("inputaction", { action: "send" });
    },
    stop() {
      this.triggerEvent("inputaction", { action: "stop" });
    },
    toggle() {
      if (this.data.recording || this.data.waiting) return;
      if (!this.data.speak) wx.hideKeyboard?.();
      this.setData({ speak: !this.data.speak }, () => this.resize());
    },
    gesture(e: WechatMiniprogram.TouchEvent) {
      const action = (
        {
          touchstart: "hold",
          touchmove: "move",
          touchend: "release",
          touchcancel: "abort",
        } as Record<string, string>
      )[e.type];
      if (action)
        this.triggerEvent("inputaction", {
          action,
          y: e.touches[0]?.clientY || 0,
        });
    },
  },
});
