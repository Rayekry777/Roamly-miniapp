import {
  openSession,
  closeSession,
  ask,
  confirmAction,
  lookupAction,
  needsSessionSync,
  turnId,
  display,
  type Session,
  type Outcome,
} from "../../services/assistant";
import { AudioChannel } from "../../services/audio";
import { session } from "../../../utils/session";
import { cityStore } from "../../../store/city";
import { ApiError } from "../../../utils/request";
import { orderDetailUrl } from "../../../utils/routes";

type Bubble = {
  id: string;
  mine?: boolean;
  text: string;
  cards?: ReturnType<typeof display>[];
  orderUrl?: string;
  orderLabel?: string;
};
const suggestions: Record<string, string[]> = {
  SHOP: ["这家店评价怎么样", "看看探店笔记", "有哪些套餐", "我有这家的券吗"],
  PRODUCT: ["看看这个套餐", "买一份", "买两份"],
  ORDER: ["查询这笔订单", "取消这笔订单"],
  VOUCHER: ["看看这张券", "哪些券快过期了"],
  HOME: ["推荐附近的美食", "找评分高的火锅店", "查看我的券包", "查待支付订单"],
};
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "网络异常，请稍后再试";
Page({
  data: {
    city: "",
    draft: "",
    transcript: "",
    notice: "",
    anchor: "",
    quick: suggestions.HOME!,
    busy: false,
    recording: false,
    waiting: false,
    cancel: false,
    audioReady: false,
    audioAvailable: false,
    muted: false,
    ready: false,
    checking: "",
    currentAction: "",
    messages: [] as Bubble[],
  },
  active: undefined as Session | undefined,
  channel: undefined as AudioChannel | undefined,
  token: "",
  source: "",
  ref: "",
  startY: 0,
  destroyed: false,
  visible: false,
  firstAudioRetry: true,
  retryTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  expiryTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  onLoad(options) {
    this.source = options.type || "";
    this.ref = options.id || "";
    this.token = session.getToken() || "";
    this.setData({
      city: cityStore.getState().selectedCity?.name || "当前城市",
      quick: suggestions[this.source] || suggestions.HOME!,
    });
    void this.connect();
  },
  onShow() {
    this.visible = true;
    if (this.token !== (session.getToken() || "")) {
      this.channel?.close();
      this.active = undefined;
      this.setData({
        messages: [],
        currentAction: "",
        ready: false,
        checking: "",
      });
      wx.navigateBack();
    }
  },
  onHide() {
    this.visible = false;
    clearTimeout(this.retryTimer);
    this.abort();
  },
  onUnload() {
    this.destroyed = true;
    clearTimeout(this.expiryTimer);
    clearTimeout(this.retryTimer);
    this.channel?.close();
    if (this.active && this.token === session.getToken())
      void closeSession(this.active).catch(() => {});
  },
  async connect() {
    if (
      this.data.busy ||
      this.data.recording ||
      this.data.waiting ||
      this.data.checking
    )
      return;
    clearTimeout(this.retryTimer);
    this.channel?.close();
    this.setData({ busy: true, audioReady: false, notice: "" });
    try {
      const s = await openSession(
        this.source,
        this.ref,
        this.active?.sessionId,
      );
      if (this.destroyed || this.token !== session.getToken()) return;
      if (this.active && this.active.contextVersion !== s.contextVersion)
        this.setData({ currentAction: "" });
      this.active = s;
      this.setData({ ready: true, audioAvailable: !!(s.audio && s.ticket) });
      if (!s.audio || !s.ticket) return;
      this.channel = new AudioChannel(s.ticket, {
        ready: (ok) => {
          if (!this.destroyed) {
            this.setData({
              audioReady: ok,
              waiting: false,
              recording: false,
              notice: ok ? "" : "音频连接已断开，仍可输入文字",
            });
            if (ok) {
              this.firstAudioRetry = false;
              this.scrollToLatest();
            } else if (this.visible && this.firstAudioRetry) {
              // 首次握手失败时换一次新票据，不重发对话或交易请求。
              this.firstAudioRetry = false;
              this.retryTimer = setTimeout(() => {
                if (
                  this.visible &&
                  !this.destroyed &&
                  this.active === s &&
                  this.token === session.getToken()
                )
                  void this.connect();
              }, 900);
            }
          }
        },
        partial: (text) => this.setData({ transcript: text }),
        final: (text, id) => {
          this.setData({ recording: false, waiting: false, transcript: "" });
          void this.submit(text, id);
        },
        error: (message) =>
          this.setData({
            notice: message,
            waiting: false,
            recording: false,
            transcript: "",
          }),
      });
    } catch (e) {
      if (e instanceof ApiError && e.code === "VOICE_STALE") {
        this.active = undefined;
        this.setData({
          ready: false,
          currentAction: "",
          messages: [],
          quick: suggestions[this.source] || suggestions.HOME!,
        });
      }
      this.setData({ notice: errorText(e) });
    } finally {
      this.setData({ busy: false });
    }
  },
  append(b: Bubble) {
    const messages = [...this.data.messages.slice(-29), b];
    this.setData({ messages }, () => this.scrollToLatest());
  },
  scrollToLatest() {
    if (this.destroyed || !this.data.messages.length) return;
    // 等待快捷选项与输入栏完成布局，避免前一条滚动覆盖快速返回的确认卡。
    this.setData({ anchor: "" });
    wx.nextTick(() => {
      const last = this.data.messages[this.data.messages.length - 1];
      if (!this.destroyed && last) this.setData({ anchor: "msg-" + last.id });
    });
  },
  edit(e: WechatMiniprogram.Input) {
    this.setData({ draft: e.detail.value });
  },
  send() {
    void this.submit(this.data.draft, turnId());
  },
  quickAsk(e: WechatMiniprogram.TouchEvent) {
    void this.submit(String(e.currentTarget.dataset.text), turnId());
  },
  async submit(text: string, id: string) {
    if (
      !this.active ||
      !this.data.ready ||
      this.data.busy ||
      !text.trim() ||
      this.data.waiting ||
      this.data.recording ||
      this.data.checking
    )
      return;
    this.channel?.stop();
    const current = this.active;
    this.setData({ draft: "", busy: true, notice: "" });
    this.append({ id: "u" + id, text: text.trim(), mine: true });
    try {
      const r = await ask(current, id, text.trim());
      if (
        this.destroyed ||
        this.active !== current ||
        this.token !== session.getToken()
      )
        return;
      current.contextVersion = r.contextVersion;
      const cards = r.cards.map(display);
      let quick = this.data.quick;
      switch (cards[0]?.kind) {
        case "SHOP":
          quick = ["第一家的评价", "第一家有哪些套餐", "换一批"];
          break;
        case "PRODUCT":
          quick = ["对比套餐", "买第一个"];
          break;
        case "ORDER_PREVIEW":
          quick = ["改成两份", "算了"];
          break;
        case "CANCEL_PREVIEW":
          quick = ["算了"];
          break;
        case "ORDER":
          quick = ["查待支付订单", "查看我的券包"];
          break;
      }
      this.setData({
        currentAction:
          cards[0]?.actionId ||
          (r.activeActionId === this.data.currentAction
            ? this.data.currentAction
            : ""),
        quick,
      });
      const card = cards[0];
      if (card?.actionId && card.expiresAt) {
        clearTimeout(this.expiryTimer);
        this.expiryTimer = setTimeout(
          () => {
            if (!this.destroyed && this.data.currentAction === card.actionId)
              this.setData({
                currentAction: "",
                quick: suggestions.HOME!,
                notice: "确认卡已过期，请重新发起。",
              });
          },
          Math.max(0, Date.parse(card.expiresAt) - Date.now()),
        );
      }
      if (
        !this.data.currentAction &&
        !cards.length &&
        this.data.quick.includes("算了")
      )
        this.setData({ quick: suggestions[this.source] || suggestions.HOME! });
      if (r.caption.includes("合计预算"))
        this.setData({ quick: ["合计", "人均"] });
      this.append({ id: "a" + id, text: r.caption, cards });
      if (this.visible && this.data.audioReady && !this.data.muted)
        this.channel?.speak(id);
    } catch (e) {
      this.setData({ notice: errorText(e), currentAction: "", draft: text });
      if (needsSessionSync(e)) this.setData({ ready: false });
    } finally {
      this.setData({ busy: false });
    }
  },
  navigate(e: WechatMiniprogram.TouchEvent) {
    const url = e.currentTarget.dataset.url;
    if (url) wx.navigateTo({ url });
  },
  async confirm(e: WechatMiniprogram.TouchEvent) {
    const id = String(e.currentTarget.dataset.action);
    if (
      !this.active ||
      this.data.busy ||
      !this.data.ready ||
      this.data.recording ||
      this.data.waiting ||
      this.token !== session.getToken() ||
      id !== this.data.currentAction ||
      this.data.checking
    )
      return;
    this.channel?.stop();
    this.setData({ busy: true, currentAction: "", notice: "", checking: id });
    try {
      this.showOutcome(await confirmAction(this.active, id));
    } catch (e) {
      if (
        e instanceof ApiError &&
        [400, 401, 404, 409].includes(e.statusCode)
      ) {
        this.setData({ checking: "", notice: errorText(e) });
      } else await this.check();
    } finally {
      this.setData({ busy: false });
    }
  },
  async check() {
    if (!this.data.checking) return;
    try {
      this.showOutcome(await lookupAction(this.data.checking));
    } catch (e) {
      this.setData({ notice: "提交结果待核对，请稍后再查。" + errorText(e) });
    }
  },
  showOutcome(o: Outcome) {
    if (
      this.destroyed ||
      !this.active ||
      this.token !== session.getToken() ||
      o.actionId !== this.data.checking
    )
      return;
    this.setData({ checking: "", notice: "", quick: suggestions.HOME! });
    if (o.status === "PENDING") {
      this.setData({
        currentAction: o.actionId,
        notice: "尚未查到提交结果，可再次点击同一张卡核对。",
      });
      return;
    }
    if (o.status !== "SUCCEEDED" || !o.orderId) {
      this.setData({ notice: "卡片已失效，请重新查询。" });
      return;
    }
    this.getOpenerEventChannel?.()?.emit?.("orderChanged");
    const pending = o.orderStatus === "PENDING_PAYMENT";
    this.append({
      id: turnId(),
      text: pending
        ? "已创建待支付订单，请前往订单页手动支付。"
        : o.orderStatus === "CANCELED"
          ? "订单已取消。"
          : "操作已完成，请查看订单最新状态。",
      orderUrl: orderDetailUrl(o.orderId),
      orderLabel: pending ? "查看订单并支付" : "查看订单",
    });
  },
  mute() {
    this.setData({ muted: !this.data.muted });
    if (this.data.muted) this.channel?.stop();
  },
  hold(e: WechatMiniprogram.TouchEvent) {
    if (
      !this.data.audioReady ||
      this.data.recording ||
      this.data.waiting ||
      this.data.busy ||
      this.data.checking
    )
      return;
    this.startY = e.touches[0]?.clientY || 0;
    this.setData({
      recording: true,
      cancel: false,
      transcript: "",
      notice: "",
    });
    this.channel?.start();
  },
  move(e: WechatMiniprogram.TouchEvent) {
    if (this.data.recording)
      this.setData({ cancel: this.startY - (e.touches[0]?.clientY || 0) > 55 });
  },
  release() {
    if (!this.data.recording) return;
    if (this.data.cancel) {
      this.abort();
      return;
    }
    this.setData({ recording: false, waiting: true });
    this.channel?.end();
  },
  abort() {
    this.channel?.stop();
    this.setData({
      recording: false,
      cancel: false,
      waiting: false,
      transcript: "",
    });
  },
});
