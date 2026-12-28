import {
  getAssistant,
  initialData,
  type Assistant,
} from "../../store/assistant";
import { session } from "../../utils/session";
import { turnId } from "../../services/assistant";
import { markTiming, timings } from "../../store/turn-metrics";
import { panelGeometry } from "./geometry";

type Binding = {
  bot: Assistant;
  sink: NonNullable<Assistant["host"]>;
  dragY?: number;
  suppressTap: boolean;
  width: number;
  baseHeight: number;
  measuring: boolean;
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
    details: false,
    dragHeight: 0,
    keyboard: 0,
    height: 0,
    status: 0,
    right: 0,
    capsuleBottom: 0,
    covered: 0,
    half: 0,
    compact: false,
    inset: 0,
    capsule: 0,
    unread: false,
  },
  lifetimes: {
    attached() {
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
    resize() {
      this.layout(this.data.keyboard);
    },
    hide() {
      this.detach();
    },
  },
  methods: {
    timingSample() {
      return timings();
    },
    toggleSteps() {
      this.setData({ details: !this.data.details });
    },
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
        if (bindings.get(this) === state) this.layout(Math.max(0, height));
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
        suppressTap: false,
        width: 0,
        baseHeight: 0,
        measuring: false,
        dragStart: 0,
        viewport: 0,
        draggedAt: 0,
        follow: true,
        scrollY: 0,
        height: 0,
        keyboard,
        sink: (patch, scroll) => {
          if (bindings.get(this) !== state) return;
          const resized =
            [
              "chips",
              "pageLabel",
              "quick",
              "notice",
              "crossCity",
              "checking",
              "pendingTurn",
              "staleHistory",
              "transcript",
              "messages",
            ].some((key) => key in patch) ||
            ("draft" in patch &&
              Boolean(patch.draft) !== Boolean(this.data.draft));
          const rendering = bot.data.pendingTurn;
          // 分块流通常只更新 messages[n]，完整列表仅用于历史恢复。
          const updates = Object.keys(patch).flatMap((key) => {
            const index = /^messages\[(\d+)\]$/.exec(key);
            const item = index && bot.data.messages[Number(index[1])];
            return item ? [item] : [];
          });
          const replacing =
            !!this.data.currentAction && patch.currentAction === "";
          this.setData(
            { ...patch, ...(patch.pendingTurn ? { details: false } : {}) },
            () => {
              if (bindings.get(this) !== state) return;
              if (rendering && patch.pendingTurn)
                markTiming(rendering, "发送反馈渲染");
              if (rendering && replacing) markTiming(rendering, "旧卡禁用渲染");
              for (const message of updates) {
                if (!message.turnId || message.mine || message.stopped)
                  continue;
                if (message.text) markTiming(message.turnId, "正文渲染");
                if (message.cards?.length)
                  markTiming(message.turnId, "业务卡渲染");
              }
              if (resized) this.measure();
              if (!scroll) return;
              if (state.follow) this.bottom();
              else if (!this.data.unread)
                this.setData({ unread: true }, () => this.measure());
            },
          );
        },
      };
      bindings.set(this, state);
      this.layout(0);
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
    },
    layout(keyboard: number, expanded?: boolean) {
      const full = expanded ?? this.data.full;
      const b = bindings.get(this);
      if (!b) return;
      const win = wx.getWindowInfo?.();
      const viewport = win?.windowHeight || 667;
      const width = win?.windowWidth || 375;
      // resize 和键盘事件在不同设备上可能先后到达，保留同屏宽的未压缩高度。
      if (!b.baseHeight || b.width !== width || viewport > b.baseHeight)
        b.baseHeight = viewport;
      b.width = width;
      b.viewport = viewport;
      b.dragY = undefined;
      const covered = Math.min(
        viewport,
        Math.max(0, keyboard - Math.max(0, b.baseHeight - viewport)),
      );
      const bounds = wx.getMenuButtonBoundingClientRect?.();
      const status = bounds?.top || win?.statusBarHeight || 32;
      const right = bounds?.left ? width - bounds.left + 8 : 100;
      const bottom = bounds?.bottom || status + 32;
      const next = panelGeometry(
        viewport,
        width,
        status,
        right,
        bottom,
        covered,
        !this.data.sheet || full || !!keyboard,
      );
      this.setData(
        {
          ...next,
          status,
          right,
          capsuleBottom: bottom,
          keyboard,
          covered,
          full,
          dragHeight: 0,
        },
        () => {
          if (bindings.get(this) !== b) return;
          this.measure();
          if (b.follow && b.bot.data.messages.length) this.bottom();
        },
      );
    },
    measure() {
      const b = bindings.get(this);
      if (!b || b.measuring) return;
      b.measuring = true;
      wx.nextTick(() => {
        if (bindings.get(this) !== b) return;
        this.createSelectorQuery()
          .select(".history")
          .boundingClientRect((r) => {
            b.measuring = false;
            if (bindings.get(this) === b && r) b.height = r.height;
          })
          .exec();
      });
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
      this.layout(0, !this.data.full);
    },
    tapGrip() {
      const b = bindings.get(this);
      if (!b || b.suppressTap) return;
      this.expand();
    },
    startDrag(e: WechatMiniprogram.TouchEvent) {
      const b = bindings.get(this);
      if (!b) return;
      b.suppressTap = false;
      if (this.data.keyboard || e.touches.length !== 1) return;
      b.dragY = e.touches[0]?.clientY;
      b.dragStart = this.data.height;
      b.draggedAt = 0;
    },
    track(e: WechatMiniprogram.TouchEvent) {
      const b = bindings.get(this);
      if (!b || b.dragY === undefined || this.data.keyboard) return;
      const y = e.touches[0]?.clientY;
      if (y === undefined || Math.abs(b.dragY - y) < 6) return;
      b.suppressTap = true;
      if (Date.now() - b.draggedAt < 24) return;
      b.draggedAt = Date.now();
      // 下拉只保留小幅位移，禁止把输入区挤出面板。
      const min = Math.max(
        this.data.half - 44,
        Math.min(this.data.half, b.width * 0.76),
      );
      const dragHeight = Math.round(
        Math.min(b.viewport, Math.max(min, b.dragStart + b.dragY - y)),
      );
      if (this.data.dragHeight === dragHeight) return;
      const { height, inset, capsule, compact } = panelGeometry(
        b.viewport,
        b.width,
        this.data.status,
        this.data.right,
        this.data.capsuleBottom,
        0,
        this.data.full,
        dragHeight,
      );
      this.setData({ height, dragHeight, inset, capsule, compact });
    },
    resetDrag() {
      const b = bindings.get(this);
      if (!b) return;
      b.suppressTap = true;
      this.layout(this.data.keyboard);
    },
    drag(e: WechatMiniprogram.TouchEvent) {
      const b = bindings.get(this);
      if (!b || b.dragY === undefined || this.data.keyboard) return;
      const distance = (e.changedTouches[0]?.clientY ?? b.dragY) - b.dragY;
      b.dragY = undefined;
      if (!b.suppressTap && Math.abs(distance) < 6) return;
      b.suppressTap = true;
      if (distance > 56 && !this.data.full) {
        this.close();
        return;
      }
      this.layout(0, distance > 56 ? false : distance < -42 || this.data.full);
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
      if (!b || b.dragY !== undefined) return;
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
        case "resize":
          this.measure();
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
      const text = String(e.currentTarget.dataset.text);
      if (text === "修改份数") {
        const action = b.bot.data.currentAction;
        if (!action || b.bot.data.busy) return;
        wx.showModal({
          title: "修改购买份数",
          editable: true,
          placeholderText: "输入 1 至 99，实际以库存和限购为准",
          confirmText: "重新核价",
          success: (res) => {
            if (
              !res.confirm ||
              bindings.get(this) !== b ||
              b.bot.data.currentAction !== action ||
              b.bot.data.busy
            )
              return;
            const count = (res.content || "").trim();
            if (!/^[1-9][0-9]?$/.test(count)) {
              wx.showToast({ title: "请输入 1 至 99 的整数", icon: "none" });
              return;
            }
            void b.bot.submit("改成" + count + "份", turnId());
          },
        });
        return;
      }
      void b.bot.submit(text, turnId());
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
        case "compare":
          void bot.compare(bot.data.comparing ? "DELETE" : "POST");
          break;
        case "routes":
          void bot.supplementRoutes();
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
                if (
                  res.confirm &&
                  bot.valid() &&
                  bindings.get(this)?.bot === bot
                )
                  bot.fresh();
              },
            });
          else bot.fresh();
          break;
      }
    },
  },
});
