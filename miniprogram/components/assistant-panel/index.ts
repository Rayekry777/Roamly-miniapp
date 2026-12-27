import {
  getAssistant,
  initialData,
  type Assistant,
} from "../../store/assistant";
import { session } from "../../utils/session";
import { turnId } from "../../services/assistant";
type Binding = {
  bot: Assistant;
  sink: NonNullable<Assistant["host"]>;
  dragY: number;
  dragStart: number;
  viewport: number;
  draggedAt: number;
  follow: boolean;
  scrollY: number;
  height: number;
  keyboard: (res: { height: number }) => void;
  network: (
    res:
      | WechatMiniprogram.GeneralCallbackResult
      | WechatMiniprogram.OnNetworkStatusChangeListenerResult,
  ) => void;
};
const bindings = new WeakMap<object, Binding>();
// 宿主通过页面栈保留时也要校验最初的身份，不能沿用另一账号的订单和券引用。
const owners = new WeakMap<object, string>();
Component({
  properties: {
    sheet: Boolean,
    source: String,
    reference: String,
    contextTitle: String,
  },
  data: {
    ...initialData(),
    full: false,
    dragHeight: 0,
    keyboard: 0,
    inset: 0,
    capsule: 0,
    unread: false,
  },
  lifetimes: {
    attached() {
      const bounds = wx.getMenuButtonBoundingClientRect?.();
      this.setData({
        inset: bounds?.top || 32,
        capsule: bounds?.width ? bounds.width + 18 : 100,
      });
      this.attach();
    },
    detached() {
      owners.delete(this);
      this.detach();
    },
  },
  pageLifetimes: {
    show() {
      this.attach();
    },
    hide() {
      this.detach();
    },
  },
  methods: {
    attach() {
      const token = session.getToken();
      const owner = owners.get(this);
      if (!token || (owner && owner !== token)) {
        this.detach();
        this.setData(initialData());
        this.close();
        return;
      }
      const mounted = bindings.get(this);
      if (mounted?.bot.valid()) return;
      if (mounted) this.detach();
      owners.set(this, token);
      const bot = getAssistant();
      const keyboard = ({ height }: { height: number }) => {
        if (!bindings.has(this)) return;
        this.setData({ keyboard: Math.max(0, height) }, () => {
          this.measure();
          if (state.follow && bot.data.messages.length) this.bottom();
        });
      };
      const state: Binding = {
        network: (res) => {
          if (
            "isConnected" in res &&
            res.isConnected &&
            bindings.get(this) === state &&
            bot.data.pendingTurn &&
            !bot.data.busy
          )
            void bot.resumeTurn();
        },
        bot,
        dragY: 0,
        dragStart: 0,
        viewport: 0,
        draggedAt: 0,
        follow: true,
        scrollY: 0,
        height: 0,
        keyboard,
        sink: (patch, scroll) => {
          if (!bindings.has(this)) return;
          this.setData(patch, () => {
            if (!scroll || !bindings.has(this)) return;
            if (state.follow) this.bottom();
            else if (!this.data.unread) this.setData({ unread: true });
          });
        },
      };
      bindings.set(this, state);
      wx.onKeyboardHeightChange?.(keyboard);
      wx.onNetworkStatusChange?.(state.network);
      bot.attach(
        state.sink,
        {
          type: this.data.source,
          id: this.data.reference,
          title: this.data.contextTitle,
        },
        () => this.triggerEvent("order"),
      );
      this.measure();
    },
    measure() {
      wx.nextTick(() =>
        this.createSelectorQuery()
          .select(".history")
          .boundingClientRect((r) => {
            const b = bindings.get(this);
            if (b && r) b.height = r.height;
          })
          .exec(),
      );
    },
    detach() {
      const b = bindings.get(this);
      if (!b) return;
      bindings.delete(this);
      wx.offKeyboardHeightChange?.(b.keyboard);
      wx.offNetworkStatusChange?.(b.network);
      b.bot.detach(b.sink);
      this.setData({
        ...initialData(),
        keyboard: 0,
        unread: false,
        dragHeight: 0,
      });
    },
    close() {
      wx.hideKeyboard?.();
      if (this.data.sheet) {
        this.detach();
        this.triggerEvent("close");
      } else if (getCurrentPages().length > 1) wx.navigateBack();
      else wx.switchTab({ url: "/pages/home/index" });
    },
    expand() {
      if (this.data.keyboard) {
        wx.hideKeyboard?.();
        return;
      }
      this.setData({ full: !this.data.full }, () => this.measure());
    },
    startDrag(e: WechatMiniprogram.TouchEvent) {
      const b = bindings.get(this);
      if (!b || this.data.keyboard) return;
      b.dragY = e.touches[0]?.clientY || 0;
      b.viewport = wx.getWindowInfo?.().windowHeight || 0;
      b.dragStart = b.viewport * (this.data.full ? 1 : 0.55);
      b.draggedAt = 0;
    },
    track(e: WechatMiniprogram.TouchEvent) {
      const b = bindings.get(this);
      if (!b?.viewport || this.data.keyboard || Date.now() - b.draggedAt < 24)
        return;
      const y = e.touches[0]?.clientY;
      if (!y || Math.abs(b.dragY - y) < 6) return;
      b.draggedAt = Date.now();
      this.setData({
        dragHeight: Math.round(
          Math.min(
            b.viewport,
            Math.max(b.viewport * 0.33, b.dragStart + b.dragY - y),
          ),
        ),
      });
    },
    resetDrag() {
      this.setData({ dragHeight: 0 });
    },
    drag(e: WechatMiniprogram.TouchEvent) {
      const b = bindings.get(this);
      if (!b || this.data.keyboard) return;
      const distance = (e.changedTouches[0]?.clientY ?? b.dragY) - b.dragY;
      this.resetDrag();
      if (distance > 56) {
        if (this.data.full) this.expand();
        else this.close();
      } else if (distance < -42 && !this.data.full) this.expand();
    },

    bottom() {
      const b = bindings.get(this);
      if (!b) return;
      b.follow = true;
      this.setData({ unread: false, anchor: "" }, () =>
        wx.nextTick(() => {
          if (bindings.get(this) === b && b.follow)
            this.setData({ anchor: "end-of-thread" });
        }),
      );
    },
    scrolling(
      e: WechatMiniprogram.CustomEvent<{
        scrollTop: number;
        scrollHeight: number;
        deltaY: number;
      }>,
    ) {
      const b = bindings.get(this);
      if (!b) return;
      const { scrollTop, scrollHeight } = e.detail;
      if (scrollTop < b.scrollY - 2) b.follow = false;
      if (b.height && scrollHeight - scrollTop - b.height < 60) {
        b.follow = true;
        if (this.data.unread) this.setData({ unread: false });
      }
      b.scrollY = scrollTop;
    },
    async older() {
      const b = bindings.get(this),
        first = this.data.messages[0];
      if (!b || !first || !this.data.more || this.data.olderBusy) return;
      b.follow = false;
      this.setData({ anchor: "" });
      if ((await b.bot.older()) && bindings.get(this) === b)
        this.setData({ anchor: "msg-" + first.id });
    },
    remove(e: WechatMiniprogram.TouchEvent) {
      bindings.get(this)?.bot.removeChip(String(e.currentTarget.dataset.key));
    },
    event(
      e: WechatMiniprogram.CustomEvent<{
        action: string;
        text?: string;
        y?: number;
        id?: string;
        index?: number;
        url?: string;
      }>,
    ) {
      const b = bindings.get(this);
      if (!b) return;
      const { action, text, y, id, index, url } = e.detail;
      switch (action) {
        case "hold":
          b.bot.hold(y || 0);
          break;
        case "move":
          b.bot.move(y || 0);
          break;
        case "release":
          b.bot.release();
          break;
        case "abort":
          b.bot.abort();
          break;
        case "draft":
          b.bot.setData({ draft: text || "" });
          break;
        case "send":
          b.follow = true;
          b.bot.send();
          break;
        case "stop":
          void b.bot.stop();
          break;
        case "confirm":
          void b.bot.confirmCard(id || "");
          break;
        case "map":
          b.bot.mapCard(id || "", index || 0);
          break;
        case "open":
          if (url) wx.navigateTo({ url });
          break;
      }
    },
    ask(e: WechatMiniprogram.TouchEvent) {
      const b = bindings.get(this);
      if (!b) return;
      b.follow = true;
      void b.bot.submit(String(e.currentTarget.dataset.text), turnId());
    },
    command(e: WechatMiniprogram.TouchEvent) {
      const bot = bindings.get(this)?.bot;
      if (!bot) return;
      switch (e.currentTarget.dataset.op) {
        case "history":
          if (!bot.data.checking)
            wx.navigateTo({
              url: "/package-ai/pages/history/index?from=panel",
            });
          break;
        case "memory":
          bot.memory();
          break;
        case "origin":
          bot.selectOrigin();
          break;
        case "refresh":
          bot.retryHistory();
          break;
        case "reconnect":
          if (!bot.cityCode) bot.fresh();
          else void bot.connect();
          break;
        case "mute":
          bot.mute();
          break;
        case "continue":
          bot.continueHere();
          break;
        case "check":
          void bot.check();
          break;
        case "resume":
          void bot.resumeTurn();
          break;
        case "new":
          if (bot.data.checking || bot.data.busyHistory) return;
          if (bot.data.draft || bot.data.pendingTurn || bot.data.currentAction)
            wx.showModal({
              title: "开始新对话？",
              content: "将结束当前回答，清空输入草稿并关闭待确认卡。",
              confirmText: "新建",
              success: (res) => {
                if (res.confirm && bot.valid()) bot.fresh();
              },
            });
          else bot.fresh();
          break;
      }
    },
  },
});
