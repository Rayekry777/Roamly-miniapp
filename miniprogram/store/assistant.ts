import type { RoutePatch } from "../services/assistant-stream";
import { startTiming, markTiming, finishTiming } from "./turn-metrics";
import {
  openSession,
  compareTask,
  cancelTurn,
  createConversation,
  readConversation,
  type Conversation,
  type TurnOptions,
  type SavedMessage,
  closeSession,
  ask,
  confirmAction,
  lookupAction,
  needsSessionSync,
  activePreview,
  hasCapability,
  audioFeatures,
  lookupTurn,
  progressText,
  followUps,
  type Origin,
  type Reply,
  turnId,
  display,
  type Session,
  type Outcome,
} from "../services/assistant";
import { AudioChannel } from "../services/assistant-audio";
import { session } from "../utils/session";
import { ensureDiscoveryContext } from "../services/city";
import { cityStore } from "../store/city";
import { ApiError } from "../utils/request";
import { orderDetailUrl } from "../utils/routes";

export type Bubble = {
  blockId?: string;
  turnId?: string;
  ordinal?: number;
  stopped?: boolean;
  id: string;
  mine?: boolean;
  text: string;
  badge?: string;
  evidence?: string[];
  warnings?: string[];
  followUp?: string;
  cards?: ReturnType<typeof display>[];
  orderUrl?: string;
  orderLabel?: string;
};
const suggestions: Record<string, string[]> = {
  SHOP: ["这家店评价怎么样", "看看探店笔记", "有哪些套餐", "我有这家的券吗"],
  PRODUCT: ["看看这个套餐", "买一份", "买两份"],
  ORDER: ["查询这笔订单", "取消这笔订单"],
  VOUCHER: ["看看这张券", "哪些券快过期了"],
  HOME: [
    "最近天气，推荐吃什么？",
    "两人一共100元，想吃不辣的",
    "查看我的券包",
    "查待支付订单",
  ],
};
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "网络异常，请稍后再试";
// 只有服务端明确表示未受理的写请求才可以直接结束等待。网关 503 仍需查原结果。
const refusedBeforeExecution = (e: unknown) =>
  e instanceof ApiError &&
  ((e.statusCode === 503 && e.code === "VOICE_DISABLED") ||
    (e.statusCode === 429 && e.code === "VOICE_LIMIT"));
const modeLabel = (mode?: string) =>
  mode === "AI" ? "AI 助手" : mode === "BASIC" ? "基础查询" : "助手查询";
function initialQuick(source: string) {
  return followUps(suggestions[source] || suggestions.HOME);
}
function warnings(items?: string[]) {
  const labels: Record<string, string> = {
    MODELS_UNAVAILABLE: "模型暂不可用，当前仅可查询。",
    WEATHER_UNAVAILABLE: "暂未获取天气。",
    ROUTE_UNAVAILABLE: "暂未获取路线。",
  };
  return (items || []).map((t) => labels[t] || t);
}
import {
  subscribeTurn,
  type TurnEvent,
  type Subscription,
} from "../services/assistant-stream";
import {
  markOrderChanged,
  onAssistantReset,
  onAssistantVisibility,
  assistantForeground,
  publishAssistantStatus,
} from "./assistant-lifecycle";
import { getEnvironment } from "../config/env";
export interface Context {
  type: string;
  id: string;
  title: string;
}
type Patch = Record<string, unknown>;
type Sink = (patch: Patch, scroll?: boolean) => void;
const cityName = (code: string) =>
  cityStore.getState().selectedCity?.code === code
    ? cityStore.getState().selectedCity!.name
    : { "610100": "西安", "330100": "杭州", "630100": "西宁" }[code] ||
      code ||
      "当前城市";
export const initialData = () => ({
  hasHistory: false,
  canInterrupt: false,
  pageLabel: "",
  more: false,
  olderBusy: false,
  crossCity: "",
  title: "",
  busyHistory: false,
  staleHistory: false,
  chips: [] as { key: string; label: string }[],
  mode: "",
  hasMemory: false,
  hasRoute: false,
  asr: false,
  tts: false,
  originLabel: "",
  routeTarget: "",
  compareTarget: "",
  comparing: false,
  pendingTurn: "",
  progress: "",
  steps: [] as string[],
  traceId: "",
  question: "",
  canTrade: false,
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
});
type AssistantData = ReturnType<typeof initialData>;
function fromHistory(item: SavedMessage): Bubble {
  const cards = (item.cards || []).map((card) =>
    display({ ...card, actionId: undefined, expiresAt: undefined }),
  );
  return {
    id: "h" + item.messageId,
    text: item.text || "",
    turnId: item.turnId,
    mine: item.role === "USER",
    cards,
    badge:
      item.role === "USER"
        ? ""
        : item.status === "GENERATING"
          ? "另一台设备正在回答"
          : item.status === "FAILED"
            ? "未完成"
            : "历史记录",
    stopped: item.status === "STOPPED",
  };
}
// 云端只保留公开卡片。重放时合并补查快照，不从已失效的路线推算新距离。
function foldSupplements(messages: Bubble[]) {
  return messages.map((m, i) => {
    const q = messages[i - 1],
      source = messages[i - 2];
    if (
      !q?.mine ||
      q.text !== "补查上轮推荐的路线" ||
      q.turnId !== m.turnId ||
      m.mine ||
      !source?.cards?.length ||
      !m.cards?.length ||
      source.cards.length !== m.cards.length
    )
      return m;
    const same = m.cards.every(
      (card, j) =>
        card.kind === source.cards?.[j]?.kind &&
        card.id === source.cards[j]?.id,
    );
    return same ? { ...m, cards: [] } : m;
  });
}
export class Assistant {
  data = initialData();
  active = undefined as Session | undefined;
  channel = undefined as AudioChannel | undefined;
  token = "";
  source = "";
  origin = undefined as Origin | undefined;
  pollTimer = undefined as ReturnType<typeof setTimeout> | undefined;
  pollUntil = 0;
  actionDeadline = 0;
  previousAction = "";
  ref = "";
  startY = 0;
  destroyed = false;
  visible = false;
  firstAudioRetry = true;
  retryTimer = undefined as ReturnType<typeof setTimeout> | undefined;
  expiryTimer = undefined as ReturnType<typeof setTimeout> | undefined;

  base = getEnvironment().apiBaseUrl;
  cityCode = cityStore.getState().selectedCity?.code || "";
  conversation?: Conversation;
  before?: number;
  host?: Sink;
  onOrder?: (id: string) => void;
  subscription?: Subscription;
  attempts = 0;
  private pollOnly = false;
  private supplement?: { id: string; source: string };
  generation = "";
  seq = 0;
  private readId = "";
  private creating = "";
  private sessionEpoch = 0;
  private stopInFlight = "";
  private retryArchive = "";
  private flowVersion = 0;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private batch: Patch = {};
  private batchScroll = false;
  private remove = new Set<string>();
  private stopQueued = false;
  private next?: { text: string; id: string };
  private createId = turnId();
  private shouldRestore = "";
  private lastPage = "";
  private sentSource = "";
  private droppedPage = "";
  private resumeSession?: {
    conversationId: string;
    expectedRevision: number;
    cityCode: string;
  };
  constructor() {
    this.token = session.getToken() || "";
    this.data.city = cityName(this.cityCode);
  }
  setData(patch: Partial<AssistantData>) {
    if (this.destroyed) return;
    Object.assign(this.data, patch);
    this.host?.(patch);
  }
  private flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const patch = this.batch,
      scroll = this.batchScroll;
    this.batch = {};
    this.batchScroll = false;
    if (Object.keys(patch).length) this.host?.(patch, scroll);
  }
  private put(b: Bubble, defer = false) {
    const items = this.data.messages;
    let i = items.findIndex((m) => m.id === b.id);
    if (i < 0) i = items.length;
    items[i] = b;
    this.batch["messages[" + i + "]"] = b;
    this.batchScroll = true;
    if (!defer) this.flush();
    else if (!this.flushTimer)
      this.flushTimer = setTimeout(() => this.flush(), 48);
  }
  append(b: Bubble) {
    this.put(b);
  }
  scrollToLatest() {
    this.host?.({}, true);
  }
  valid() {
    return (
      !this.destroyed &&
      this.token === session.getToken() &&
      this.base === getEnvironment().apiBaseUrl
    );
  }
  attach(sink: Sink, context: Context, onOrder: (id: string) => void) {
    if (this.host && this.host !== sink) this.onHide();
    this.host = sink;
    this.onOrder = onOrder;
    this.visible = true;
    const key = context.type + ":" + context.id;
    if (key !== this.lastPage) this.droppedPage = "";
    this.lastPage = key;
    if (this.droppedPage !== key) {
      this.source = context.type;
      this.ref = context.id;
      this.data.pageLabel =
        this.source && this.ref
          ? context.title ||
            {
              SHOP: "当前门店",
              PRODUCT: "当前套餐",
              ORDER: "这笔订单",
              VOUCHER: "这张券",
            }[this.source] ||
            "当前页面"
          : "";
    }
    const current = cityStore.getState().selectedCity;
    if (!this.cityCode && current) {
      this.cityCode = current.code;
      this.data.city = current.name;
    }
    if (current && current.code !== this.cityCode)
      this.data.crossCity = current.name;
    else this.data.crossCity = "";
    if (!this.data.messages.length) this.data.quick = initialQuick(this.source);
    sink(
      { ...this.data, messages: [...this.data.messages] },
      !!this.data.messages.length,
    );
    this.onShow();
    if (
      !this.active &&
      !this.data.busy &&
      !this.data.busyHistory &&
      !this.data.staleHistory &&
      !this.data.crossCity
    ) {
      if (!this.cityCode) void this.openInCity();
      else void this.connect();
    }
  }
  private async openInCity() {
    const epoch = this.sessionEpoch;
    this.setData({ busy: true, progress: "正在读取城市…" });
    try {
      const city = await ensureDiscoveryContext();
      if (epoch !== this.sessionEpoch || !this.valid()) return;
      this.cityCode = city.code;
      this.setData({ city: city.name, busy: false, progress: "" });
      if (this.visible) await this.connect();
    } catch (e) {
      if (epoch === this.sessionEpoch)
        this.setData({ busy: false, progress: "", notice: errorText(e) });
    }
  }
  detach(sink: Sink) {
    if (this.host !== sink) return;
    this.onHide();
    this.host = undefined;
    this.onOrder = undefined;
  }
  removeChip(key: string) {
    if (this.data.checking) return;
    if (key === "source") {
      this.droppedPage = this.lastPage;
      this.source = "";
      this.ref = "";
      this.setData({ pageLabel: "", quick: initialQuick("") });
    }
    this.remove.add(key);
    this.setData({
      chips: this.data.chips.filter((c) => c.key !== key),
      currentAction: "",
    });
  }
  private extractChips(text: string) {
    const chips = new Map(this.data.chips.map((c) => [c.key, c.label]));
    const people = /([一二两三四五六七八九十0-9]+)个?人(?!均)/.exec(text)?.[1];
    const budget =
      /((?:人均|合计|一共|总共|预算)?[一二两三四五六七八九十百千0-9]+(?:元|块))/.exec(
        text,
      )?.[1];
    if (people) chips.set("people", people + "人");
    const corrected =
      /(?:不是\s*\d+(?:元|块)?[，, ]*(?:而?是|改为)|改为|改成)\s*(\d+)(?:元|块)/.exec(
        text,
      );
    if (/不限预算|价格不限|不看价格/.test(text)) chips.delete("budget");
    else if (corrected)
      chips.set(
        "budget",
        (text.includes("人均") ? "人均" : "预算") + corrected[1] + "元",
      );
    else if (budget) chips.set("budget", budget);
    if (/不能吃辣|吃不了辣|不吃辣|不辣|不要辣|免辣/.test(text))
      chips.set("mildOnly", "不辣");
    else if (/可以吃辣|辣也行|辣度不限/.test(text)) chips.delete("mildOnly");
    this.setData({
      chips: Array.from(chips, ([key, label]) => ({ key, label })),
    });
  }
  private unread: "" | "有新结果" | "部分结果可查看" = "";
  private backgroundDelay = 2000;
  observeHiddenTurn() {
    clearTimeout(this.pollTimer);
    const s = this.active,
      id = this.data.pendingTurn;
    if (
      !s ||
      !id ||
      !this.current(s) ||
      this.visible ||
      !assistantForeground() ||
      !hasCapability(s, "turnProgress")
    )
      return;
    if (Date.now() >= this.pollUntil) {
      publishAssistantStatus("待同步");
      return;
    }
    publishAssistantStatus("查询中");
    this.pollTimer = setTimeout(() => {
      if (
        !assistantForeground() ||
        this.visible ||
        !this.current(s) ||
        this.data.pendingTurn !== id
      )
        return;
      if (this.cityCode !== cityStore.getState().selectedCity?.code) {
        publishAssistantStatus("");
        return;
      }
      this.backgroundDelay = Math.min(this.backgroundDelay * 2, 8000);
      if (this.readId || this.creating || this.stopInFlight)
        this.observeHiddenTurn();
      else void this.requestTurn(s, id);
    }, this.backgroundDelay);
  }
  onShow() {
    this.visible = true;
    clearTimeout(this.pollTimer);
    this.backgroundDelay = 2000;
    this.unread = "";
    publishAssistantStatus("");
    if (!this.valid()) {
      this.dispose();
      return;
    }
    if (this.shouldRestore) {
      const id = this.shouldRestore;
      this.shouldRestore = "";
      void this.restore(id);
      return;
    }
    if (this.data.pendingTurn && !this.subscription) void this.resumeTurn();
    if (this.data.currentAction && Date.now() >= this.actionDeadline)
      this.setData({ currentAction: "" });
  }
  private disconnect() {
    this.flowVersion++;
    this.subscription?.abort();
    this.subscription = undefined;
    clearTimeout(this.pollTimer);
    this.flush();
  }
  onHide() {
    this.visible = false;
    clearTimeout(this.retryTimer);
    this.disconnect();
    if (this.data.pendingTurn) this.setData({ busy: false });
    this.abort();
    this.observeHiddenTurn();
  }
  dispose() {
    this.sessionEpoch++;
    this.onHide();
    clearTimeout(this.pollTimer);
    publishAssistantStatus("");
    clearTimeout(this.expiryTimer);
    this.channel?.close();
    this.active = undefined;
    this.channel = undefined;
    this.conversation = undefined;
    this.origin = undefined;
    this.next = undefined;
    this.setData(initialData());
    this.destroyed = true;
    this.host = undefined;
    this.onOrder = undefined;
    this.token = "";
  }
  private reset() {
    clearTimeout(this.compareTimer);
    this.compareEpoch++;
    this.supplement = undefined;
    publishAssistantStatus("");
    this.sessionEpoch++;
    this.retryArchive = "";
    const s = this.active;
    this.disconnect();
    this.stopQueued = false;
    this.next = undefined;
    this.readId = "";
    this.creating = "";
    this.stopInFlight = "";
    this.channel?.close();
    this.channel = undefined;
    this.active = undefined;
    clearTimeout(this.expiryTimer);
    clearTimeout(this.retryTimer);
    if (s && this.valid()) void closeSession(s).catch(() => {});
    this.origin = undefined;
    this.previousAction = "";
    this.createId = turnId();
    this.remove.clear();
    this.before = undefined;
    this.generation = "";
    this.seq = 0;
    this.conversation = undefined;
    this.resumeSession = undefined;
    this.cityCode = cityStore.getState().selectedCity?.code || "";
    this.setData({
      ...initialData(),
      pageLabel: this.data.pageLabel,
      city: cityName(this.cityCode),
      quick: initialQuick(this.source),
      hasHistory: this.data.hasHistory,
      hasMemory: this.data.hasMemory,
    });
  }
  forget() {
    this.reset();
    this.shouldRestore = "";
  }
  fresh() {
    if (this.data.checking || this.data.busyHistory) return;
    this.reset();
    if (!this.cityCode) void this.openInCity();
    else void this.connect();
  }
  continueHere() {
    this.droppedPage = this.lastPage;
    this.source = "";
    this.ref = "";
    this.setData({ crossCity: "", pageLabel: "", quick: initialQuick("") });
    if (!this.active && !this.data.busy && !this.data.staleHistory)
      void this.connect();
  }
  selectHistory(id: string) {
    if (this.data.checking) return;
    if (
      id === this.conversation?.conversationId &&
      (this.data.pendingTurn || this.data.currentAction)
    )
      return;
    this.shouldRestore = id;
  }
  retryHistory() {
    const id = this.conversation?.conversationId || this.retryArchive;
    if (id) void this.restore(id);
    else this.fresh();
  }
  async restore(id: string, notice = "") {
    if (this.data.checking || this.data.busyHistory) return;
    const draft =
      this.conversation?.conversationId === id ? this.data.draft : "";
    this.reset();
    const epoch = this.sessionEpoch;
    this.retryArchive = id;
    this.setData({
      busyHistory: true,
      hasHistory: true,
      draft,
      notice: "正在同步聊天记录…",
    });
    try {
      const page = await readConversation(id);
      if (!this.valid() || epoch !== this.sessionEpoch) return;
      const c = page.conversation;
      this.conversation = c;
      this.before = page.nextBefore;
      this.cityCode = c.cityCode;
      const here = cityStore.getState().selectedCity;
      const crossCity = here && here.code !== c.cityCode ? here.name : "";
      this.resumeSession = {
        conversationId: c.conversationId,
        expectedRevision: c.revision,
        cityCode: c.cityCode,
      };
      this.setData({
        title: c.title,
        city: cityName(c.cityCode),
        crossCity,
        messages: foldSupplements(page.items.map(fromHistory)),
        more: this.before != null,
        staleHistory: !!c.activeTurnId,
        notice: c.activeTurnId ? "另一台设备正在回答，请稍后同步。" : notice,
      });
      this.scrollToLatest();
      if (!c.activeTurnId && !crossCity) {
        await this.connect();
        if (notice && this.data.ready) this.setData({ notice });
      }
    } catch (e) {
      if (this.valid() && epoch === this.sessionEpoch) {
        if (e instanceof ApiError && e.code === "CONVERSATION_NOT_FOUND")
          this.retryArchive = "";
        this.setData({ notice: errorText(e), staleHistory: true });
      }
    } finally {
      if (epoch === this.sessionEpoch) this.setData({ busyHistory: false });
    }
  }
  async older() {
    const c = this.conversation;
    if (!c || this.before == null || this.data.olderBusy) return 0;
    this.setData({ olderBusy: true });
    try {
      const page = await readConversation(c.conversationId, this.before);
      if (!this.valid() || c !== this.conversation) return 0;
      const existing = new Set(this.data.messages.map((m) => m.id));
      const items = page.items
        .map(fromHistory)
        .filter((m) => !existing.has(m.id));
      this.flush();
      this.before = page.nextBefore;
      this.setData({
        messages: foldSupplements([...items, ...this.data.messages]),
        more: this.before != null,
      });
      return items.length;
    } catch (e) {
      this.setData({ notice: errorText(e) });
      return 0;
    } finally {
      this.setData({ olderBusy: false });
    }
  }
  async connect() {
    if (
      this.data.busy ||
      this.data.recording ||
      this.data.waiting ||
      this.data.pendingTurn ||
      this.data.checking
    )
      return;
    clearTimeout(this.retryTimer);
    const epoch = this.sessionEpoch;
    this.channel?.close();
    this.setData({
      busy: true,
      audioReady: false,
      notice: "",
      currentAction: "",
      canTrade: false,
    });
    try {
      const s = await openSession(
        this.source,
        this.ref,
        this.active?.sessionId,
        this.active ? undefined : this.resumeSession,
      );
      if (!this.valid() || epoch !== this.sessionEpoch) return;
      if (this.resumeSession && !this.active && !hasCapability(s, "historyV1"))
        throw new Error("当前服务仅可回看历史，暂不支持续聊。");
      this.sentSource = this.source + ":" + this.ref;
      this.active = s;
      const features = audioFeatures(s);
      this.setData({
        ready: true,
        audioAvailable: features.asr || features.tts,
        ...features,
        mode: modeLabel(s.mode),
        hasHistory: hasCapability(s, "historyV1"),
        canInterrupt: hasCapability(s, "interruptV1"),
        hasMemory: hasCapability(s, "memory"),
        hasRoute: hasCapability(s, "evidenceCards"),
        quick: initialQuick(this.source),
      });
      if (!(features.asr || features.tts) || !s.ticket) return;
      this.channel = new AudioChannel(s.ticket, {
        ready: (ok) => {
          if (this.current(s)) {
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
        partial: (text) => {
          if (this.current(s) && this.visible)
            this.setData({ transcript: text });
        },
        final: (text, id) => {
          if (!this.current(s) || !this.visible || !features.asr) return;
          this.setData({ recording: false, waiting: false, transcript: "" });
          void this.submit(text, id, true);
        },
        error: (message) => {
          if (this.current(s))
            this.setData({
              notice: message,
              waiting: false,
              recording: false,
              transcript: "",
            });
        },
      });
    } catch (e) {
      if (!this.valid() || epoch !== this.sessionEpoch) return;
      if (
        e instanceof ApiError &&
        [
          "VOICE_STALE",
          "CONVERSATION_CONFLICT",
          "CONVERSATION_NOT_FOUND",
        ].includes(e.code)
      ) {
        this.active = undefined;
        this.setData({
          ready: false,
          currentAction: "",
          staleHistory: !!this.conversation,
          quick: initialQuick(this.source),
        });
      }
      this.setData({ notice: errorText(e) });
    } finally {
      if (epoch === this.sessionEpoch) this.setData({ busy: false });
    }
  }
  current(s: Session) {
    return this.active === s && this.valid();
  }

  send() {
    void this.submit(this.data.draft, turnId());
  }
  private queued() {
    return this.next;
  }
  private compareTimer?: ReturnType<typeof setTimeout>;
  private compareEpoch = 0;
  async compare(method: "POST" | "GET" | "DELETE" = "POST", attempt = 0) {
    const s = this.active,
      id = this.data.compareTarget;
    if (
      !s ||
      !this.current(s) ||
      !id ||
      this.data.pendingTurn ||
      this.data.crossCity ||
      !hasCapability(s, "comparisonV1")
    )
      return;
    const epoch = ++this.compareEpoch;
    clearTimeout(this.compareTimer);
    const valid = () =>
      this.current(s) &&
      this.data.compareTarget === id &&
      this.compareEpoch === epoch;
    this.setData({
      comparing: true,
      notice: "正在分别核对套餐价格和已知路线…",
    });
    try {
      const result = await compareTask(s, id, method);
      if (!valid() || result.turnId !== id) return;
      if (result.status === "RUNNING" && attempt < 12) {
        this.compareTimer = setTimeout(
          () => void this.compare("GET", attempt + 1),
          Math.min(3000, 500 + attempt * 400),
        );
        return;
      }
      this.setData({
        comparing: false,
        compareTarget: result.status === "RUNNING" ? id : "",
        notice:
          result.status === "CANCELLED"
            ? "已停止比较。"
            : result.status === "RUNNING"
              ? "稍后可点击原按钮查看结果。"
              : "",
      });
      if (result.status === "COMPLETED") {
        this.put({
          id: "compare-" + id,
          turnId: id,
          text: result.summaries.join("\n"),
          badge: "套餐核验 · 仅供参考",
        });
        if (
          !this.visible &&
          this.cityCode === cityStore.getState().selectedCity?.code
        )
          publishAssistantStatus("有新结果");
      }
    } catch (e) {
      if (valid()) this.setData({ comparing: false, notice: errorText(e) });
    }
  }
  async supplementRoutes() {
    const source = this.data.routeTarget;
    if (
      !source ||
      !this.origin ||
      !("originLabel" in this.origin) ||
      !this.origin.originLabel ||
      this.data.pendingTurn ||
      this.data.currentAction ||
      !this.active ||
      !hasCapability(this.active, "routePatchV1")
    )
      return;
    await this.submit("补查上轮推荐的路线", turnId(), false, source);
  }
  async submit(text: string, id: string, spoken = false, routeSource?: string) {
    const s = this.active;
    text = text.trim();
    if (
      !s ||
      !this.current(s) ||
      !this.data.ready ||
      !text ||
      this.data.waiting ||
      this.data.recording ||
      this.data.checking ||
      this.data.crossCity ||
      this.data.staleHistory
    )
      return;
    if (text.length > 300) {
      this.setData({ notice: "请将问题缩短到 300 字以内。" });
      return;
    }
    const pending = this.data.pendingTurn;
    if (this.data.busy && !pending) return;
    const options: TurnOptions = {};
    if (pending) {
      if (!this.data.canInterrupt) return;
      if (this.creating === pending) {
        this.next = { text, id };
        this.stopQueued = false;
        this.setData({ progress: "正在切换问题…" });
        return;
      }
      options.supersedesTurnId = pending;
      options.seenSeq = this.seq;
      this.markStopped(pending);
    }
    this.disconnect();
    this.channel?.stop();
    clearTimeout(this.expiryTimer);
    this.previousAction = this.data.currentAction;
    this.pollUntil = Date.now() + 40000;
    this.seq = 0;
    this.generation = "";
    this.attempts = 0;
    clearTimeout(this.compareTimer);
    this.compareEpoch++;
    this.pollOnly = false;
    this.supplement = routeSource ? { id, source: routeSource } : undefined;
    this.next = undefined;
    this.stopQueued = false;
    startTiming(id);
    this.setData({
      ...(!spoken && !routeSource ? { draft: "" } : {}),
      routeTarget: "",
      compareTarget: "",
      comparing: false,
      busy: true,
      notice: "",
      currentAction: "",
      canTrade: false,
      pendingTurn: id,
      progress: "正在理解你的问题…",
      steps: [],
      traceId: "",
      question: "",
    });
    this.append({ id: "u" + id, text, mine: true, turnId: id });
    if (!routeSource) this.extractChips(text);
    if (routeSource) options.routeSourceTurnId = routeSource;
    else if (
      hasCapability(s, "turnEventsV1") ||
      hasCapability(s, "historyV1")
    ) {
      if (this.source && this.ref)
        options.pageContext = { sourceType: this.source, sourceId: this.ref };
      if (this.remove.size) options.removedConditions = [...this.remove];
    } else if (
      this.sentSource !== this.source + ":" + this.ref &&
      (this.source || this.remove.has("source"))
    ) {
      // 旧服务只在建连时读取页面，切换对象时不沿用上页的引用。
      this.active = undefined;
      this.remove.clear();
      this.setData({
        ready: false,
        busy: false,
        pendingTurn: "",
        draft: text,
        notice: "页面已变化，请确认后重新发送。",
      });
      void closeSession(s).catch(() => {});
      await this.connect();
      return;
    }
    if (!routeSource) this.remove.clear();
    if (this.data.hasHistory && !this.conversation && this.cityCode) {
      this.creating = this.readId = id;
      try {
        const c = await createConversation(this.cityCode, this.createId);
        if (!this.current(s) || id !== this.data.pendingTurn) return;
        this.creating = "";
        this.conversation = c;
        if (this.stopQueued || this.queued()) {
          const next = this.queued();
          this.next = undefined;
          this.stopQueued = false;
          this.readId = "";
          this.markStopped(id);
          this.setData({ pendingTurn: "", busy: false, progress: "" });
          if (next) await this.submit(next.text, next.id);
          return;
        }
      } catch (e) {
        if (this.current(s))
          this.setData({
            busy: false,
            pendingTurn: "",
            progress: "",
            draft: this.queued()?.text || text,
            notice: "未能保存对话，问题尚未发出。" + errorText(e),
          });
        if (this.creating === id) this.creating = this.readId = "";
        return;
      }
      this.readId = "";
    }
    if (this.conversation) {
      options.conversationId = this.conversation.conversationId;
      options.expectedRevision = this.conversation.revision;
    }
    await this.requestTurn(s, id, text, options);
  }
  private revision(r: Partial<Reply>) {
    if (
      this.conversation &&
      r.revision != null &&
      (!r.conversationId ||
        r.conversationId === this.conversation.conversationId)
    )
      this.conversation.revision = Math.max(
        this.conversation.revision,
        r.revision,
      );
  }
  private markStopped(id: string) {
    const msg = this.data.messages[this.data.messages.length - 1];
    if (msg?.turnId === id) this.put({ ...msg, stopped: true });
  }
  private patchRoutes(source: string, cards: RoutePatch[]) {
    for (const block of this.data.messages) {
      if (block.turnId !== source || !block.cards?.length) continue;
      const patched = block.cards.map((old) => {
        if (old.actionId || !["SHOP", "PRODUCT"].includes(old.kind)) return old;
        const update = cards.find(
          (v) =>
            v.id === old.id && v.kind === old.kind && v.shopId === old.shopId,
        );
        if (!update) return old;
        const {
          longitude,
          latitude,
          routeMeters,
          routeSeconds,
          travelMode,
          originLabel,
        } = update;
        return display({
          ...old,
          longitude,
          latitude,
          routeMeters,
          routeSeconds,
          travelMode,
          originLabel,
        });
      });
      this.put({ ...block, cards: patched }, true);
    }
    this.flush();
  }
  private receive(id: string, e: TurnEvent) {
    markTiming(id, "首事件");
    if (e.type === "text") markTiming(id, "首段文字");
    if (e.type === "card") markTiming(id, "首张卡片");
    if (e.type === "done") markTiming(id, "流结束");
    if (e.type === "routePatch") {
      if (
        this.supplement?.id === id &&
        this.supplement.source === e.payload.sourceTurnId
      )
        this.patchRoutes(e.payload.sourceTurnId, e.payload.patches);
    } else if (e.type === "text" || e.type === "card") {
      const p = e.payload;
      const old = this.data.messages.find(
        (m) => m.turnId === id && m.blockId === p.blockId,
      );
      const b: Bubble = old
        ? { ...old }
        : {
            turnId: id,
            blockId: p.blockId,
            id: "b" + id + "-" + e.seq,
            text: "",
            ordinal: p.ordinal,
          };
      if (e.type === "text") b.text = e.payload.text;
      else if (!e.payload.card.kind.endsWith("_PREVIEW"))
        b.cards = [display({ ...e.payload.card, actionId: undefined })];
      if (b.text || b.cards?.length) this.put(b, !!old && e.type !== "card");
    } else if (e.type === "stage") {
      const progress = progressText({ stage: e.payload.stage } as Reply);
      const steps = this.data.steps;
      this.setData({
        progress,
        steps:
          steps[steps.length - 1] === progress
            ? steps
            : [...steps, progress].slice(-6),
      });
    } else if (e.type === "warning")
      this.setData({ notice: warnings([e.payload.text]).join("") });
    else if (e.type === "followUps")
      this.setData({ quick: followUps(e.payload.items) });
    else {
      this.revision(e.payload);
      if (
        e.type === "done" &&
        this.active &&
        hasCapability(this.active, "turnEventsV2") &&
        e.payload.filters
      ) {
        const chips = Object.entries(e.payload.filters)
          .filter(
            ([key, label]) =>
              [
                "people",
                "budget",
                "mildOnly",
                "keyword",
                "noCilantro",
              ].includes(key) &&
              !this.remove.has(key) &&
              typeof label === "string",
          )
          .map(([key, label]) => ({ key, label: label.slice(0, 20) }));
        this.setData({
          chips,
          question: e.payload.question || "",
          traceId: /^[a-f0-9]{8}-[a-f0-9]{4}$/.test(e.payload.traceId || "")
            ? e.payload.traceId || ""
            : "",
        });
      }
    }
    this.seq = e.seq;
  }
  private stream(s: Session, id: string) {
    const version = ++this.flowVersion;
    const live = () =>
      this.current(s) &&
      this.visible &&
      version === this.flowVersion &&
      this.data.pendingTurn === id;
    this.subscription = subscribeTurn(
      s.sessionId,
      id,
      this.generation,
      this.seq,
      (e) => {
        if (live()) this.receive(id, e);
      },
      (result) => {
        if (!live()) return;
        this.subscription = undefined;
        this.flush();
        if (
          result === "retry" &&
          this.attempts++ < 2 &&
          Date.now() < this.pollUntil
        ) {
          this.pollTimer = setTimeout(() => {
            if (live()) this.stream(s, id);
          }, 400 * this.attempts);
        } else {
          this.pollOnly = true;
          void this.requestTurn(s, id);
        }
      },
    );
  }
  async stop() {
    const s = this.active,
      id = this.data.pendingTurn;
    if (
      !s ||
      !id ||
      !this.data.canInterrupt ||
      !this.current(s) ||
      this.data.checking
    )
      return;
    this.next = undefined;
    if (this.stopInFlight === id) return;
    if (this.creating === id) {
      this.stopQueued = true;
      this.setData({ progress: "正在停止…" });
      return;
    }
    this.disconnect();
    const generation = this.generation;
    this.stopInFlight = id;
    this.setData({ busy: true, progress: "正在停止…" });
    try {
      const r = await cancelTurn(s, id, generation, this.seq);
      if (!this.current(s) || this.data.pendingTurn !== id) return;
      this.revision(r);
      if (r.status === "COMPLETED" && r.contextVersion > s.contextVersion) {
        this.completeTurn(s, id, r);
        return;
      }
      if (r.status !== "CANCELLED" && r.status !== "FAILED") {
        this.pollOnly = true;
        this.poll(s, id);
        return;
      }
      if (r.contextVersion > s.contextVersion)
        s.contextVersion = r.contextVersion;
      this.markStopped(id);
      this.setData({ pendingTurn: "", busy: false, progress: "", notice: "" });
    } catch {
      if (this.current(s) && id === this.data.pendingTurn)
        this.setData({
          busy: false,
          progress: "",
          notice: "未能确认停止，请查询原问题进度。",
        });
    } finally {
      if (this.stopInFlight === id) this.stopInFlight = "";
    }
  }
  async requestTurn(
    s: Session,
    id: string,
    text?: string,
    options?: TurnOptions,
  ) {
    // 只在用户发送时 POST 一次，重连续查沿用原始编号。
    if (this.readId === id || !this.current(s) || this.data.pendingTurn !== id)
      return;
    this.readId = id;
    let awaitingReplay = false;
    try {
      const r =
        text !== undefined
          ? await ask(s, id, text, this.origin, options)
          : await lookupTurn(s, id);
      if (
        !this.current(s) ||
        this.data.pendingTurn !== id ||
        this.stopInFlight === id
      )
        return;
      if (
        (r.turnId && r.turnId !== id) ||
        (r.conversationId &&
          this.conversation?.conversationId !== r.conversationId) ||
        (r.generation && this.generation && r.generation !== this.generation)
      )
        throw new Error("回复编号不匹配，请重新连接。");
      this.revision(r);
      if (r.status === "RUNNING" || r.status === "PENDING") {
        if (r.generation) this.generation = r.generation;
        if (
          hasCapability(s, "turnEventsV1") &&
          this.generation &&
          !this.pollOnly &&
          this.visible
        ) {
          this.setData({ busy: true, progress: progressText(r) });
          this.stream(s, id);
          return;
        }
        if (!hasCapability(s, "turnProgress"))
          throw new Error("当前服务暂不支持进度查询。");
        this.setData({ progress: progressText(r) });
        this.poll(s, id, r.pollAfterMs);
        return;
      }
      if (r.status && r.status !== "COMPLETED") {
        if (r.contextVersion > s.contextVersion)
          s.contextVersion = r.contextVersion;
        this.markStopped(id);
        this.setData({
          busy: false,
          pendingTurn: "",
          progress: "",
          notice:
            r.caption ||
            (r.status === "CANCELLED"
              ? "这次查询已取消。"
              : "这次查询未完成。"),
          quick: initialQuick(this.source),
        });
        return;
      }
      if (
        !Array.isArray(r.cards) ||
        !Number.isInteger(r.contextVersion) ||
        r.contextVersion <= s.contextVersion
      )
        throw new Error("会话状态已变化，请重新连接。");
      // 终态查询没有 V2 的反馈编号、澄清槽和筛选标签。收起时只提醒，
      // 展开后从原游标续读 done，避免先拼一份结果再重复追加卡片。
      if (
        r.status === "COMPLETED" &&
        r.generation &&
        (r.seq || 0) > this.seq &&
        !this.pollOnly &&
        hasCapability(s, "turnEventsV1") &&
        hasCapability(s, "turnEventsV2")
      ) {
        this.generation = r.generation;
        if (this.visible) this.stream(s, id);
        else {
          awaitingReplay = true;
          clearTimeout(this.pollTimer);
          if (this.cityCode === cityStore.getState().selectedCity?.code)
            publishAssistantStatus(
              r.warnings?.length ? "部分结果可查看" : "有新结果",
            );
        }
        return;
      }
      this.completeTurn(s, id, r);
    } catch (e) {
      if (
        !this.current(s) ||
        this.data.pendingTurn !== id ||
        this.stopInFlight === id
      )
        return;
      const uncertain =
        e instanceof ApiError &&
        (e.statusCode === 0 || e.statusCode >= 500) &&
        !(text !== undefined && refusedBeforeExecution(e));
      if (uncertain && hasCapability(s, "turnProgress")) {
        if (text !== undefined && e.statusCode === 0) this.poll(s, id, 600);
        else
          this.setData({
            busy: false,
            progress: "",
            notice: "暂未取得结果，请查询原问题的进度。",
          });
        return;
      }
      if (e instanceof ApiError && this.conversation) {
        if (e.code === "CONVERSATION_CONFLICT" || e.code === "VOICE_STALE") {
          this.setData({ draft: this.data.draft || text || "" });
          await this.restore(
            this.conversation.conversationId,
            "会话已更新，请核对后再提问。",
          );
          return;
        }
        if (e.code === "CONVERSATION_NOT_FOUND") {
          this.reset();
          this.setData({ notice: "这段对话已删除或过期。" });
          return;
        }
      }
      const stale = e instanceof ApiError && e.code === "VOICE_STALE";
      const sync = needsSessionSync(e) || !(e instanceof ApiError);
      this.setData({
        ...(e instanceof ApiError && e.code === "VOICE_DISABLED"
          ? { mode: modeLabel("BASIC"), canTrade: false, currentAction: "" }
          : {}),
        busy: false,
        pendingTurn: "",
        progress: "",
        notice: errorText(e),
        quick: initialQuick(this.source),
        ready: !sync,
        draft:
          this.data.draft || this.next?.text || (uncertain ? "" : text || ""),
      });
      if (stale && this.visible) {
        await this.connect();
        if (this.data.ready)
          this.setData({ notice: "已同步会话。请核对后再提问。" });
      }
    } finally {
      if (this.readId === id) this.readId = "";
      if (!this.visible && this.current(s)) {
        if (this.data.pendingTurn === id && !awaitingReplay)
          this.observeHiddenTurn();
        else if (!this.data.pendingTurn) publishAssistantStatus(this.unread);
      }
    }
  }
  poll(s: Session, id: string, delay?: number) {
    clearTimeout(this.pollTimer);
    if (!this.visible) {
      this.observeHiddenTurn();
      return;
    }
    if (Date.now() >= this.pollUntil) {
      this.setData({
        busy: false,
        progress: "",
        notice: "问题还在处理中，可继续查询进度。",
      });
      return;
    }
    this.setData({ busy: true });
    this.pollTimer = setTimeout(
      () => {
        if (this.visible && this.current(s) && this.data.pendingTurn === id)
          void this.requestTurn(s, id);
      },
      Math.min(5000, Math.max(500, delay || 900)),
    );
  }
  async resumeTurn() {
    if (this.subscription || this.stopInFlight) return;
    const s = this.active,
      id = this.data.pendingTurn;
    if (
      !s ||
      !id ||
      !!this.readId ||
      !this.current(s) ||
      !hasCapability(s, "turnProgress")
    )
      return;
    this.pollUntil = Date.now() + 40000;
    this.setData({ busy: true, notice: "", progress: "正在查询原问题的结果…" });
    if (this.generation && !this.pollOnly && hasCapability(s, "turnEventsV1"))
      this.stream(s, id);
    else await this.requestTurn(s, id);
  }
  completeTurn(s: Session, id: string, r: Reply) {
    if (
      !this.visible &&
      this.cityCode === cityStore.getState().selectedCity?.code
    )
      this.unread = r.warnings?.length ? "部分结果可查看" : "有新结果";
    finishTiming(id, r.mode);
    this.disconnect();
    s.contextVersion = r.contextVersion;
    // 服务端保留本次会话的起点。重复提交起点会重置已有的步行和驾车条件。
    this.origin = undefined;
    const supplement = this.supplement?.id === id ? this.supplement : undefined;
    this.supplement = undefined;
    const cards = r.cards.map(display);
    if (supplement && r.status === "COMPLETED" && r.mode === "AI") {
      this.patchRoutes(supplement.source, cards);
    }
    // “确认下单”仅提示点击，只有服务端明确保留同一提议时才沿用其原始有效期。
    const retained =
      !r.cards.length &&
      this.previousAction &&
      this.previousAction === r.activeActionId
        ? this.data.messages
            .flatMap((message) => message.cards || [])
            .find((card) => card.actionId === this.previousAction)
        : undefined;
    const active = activePreview(retained ? { ...r, cards: [retained] } : r);
    this.previousAction = "";
    const canTrade =
      r.mode === "AI" && r.canTrade === true && r.status === "COMPLETED";
    const replies = followUps(r.followUps);
    let quick = initialQuick(this.source);
    switch (cards[0]?.kind) {
      case "SHOP":
        quick = ["第一家的评价", "第一家有哪些套餐", "换一批"];
        break;
      case "PRODUCT":
        quick = canTrade
          ? ["对比套餐", "买第一个"]
          : ["对比套餐", "第一款怎么用"];
        break;
      case "ORDER":
        quick = ["查待支付订单", "查看我的券包"];
        break;
    }
    if (r.caption?.includes("合计预算")) quick = ["合计", "人均"];
    if (replies.length) quick = replies;
    if (active)
      quick = active.kind === "ORDER_PREVIEW" ? ["修改份数", "算了"] : ["算了"];
    this.setData({
      busy: false,
      progress: "",
      pendingTurn: "",
      canTrade,
      quick,
      compareTarget:
        hasCapability(s, "comparisonV1") &&
        r.status === "COMPLETED" &&
        r.mode === "AI" &&
        cards.length >= 2 &&
        cards.every((card) => card.kind === "PRODUCT" && !card.actionId)
          ? id
          : "",
      routeTarget:
        !supplement &&
        hasCapability(s, "routePatchV1") &&
        r.status === "COMPLETED" &&
        r.mode === "AI" &&
        !active &&
        cards.length &&
        cards.every((v) => !v.actionId && ["SHOP", "PRODUCT"].includes(v.kind))
          ? id
          : "",
      currentAction: active?.actionId || "",
      mode: modeLabel(r.mode),
      notice: "",
    });
    if (active?.expiresAt) {
      this.actionDeadline = Date.parse(active.expiresAt);
      this.expiryTimer = setTimeout(
        () => {
          if (this.current(s) && this.data.currentAction === active.actionId)
            this.setData({
              currentAction: "",
              quick: initialQuick(this.source),
              notice: "确认卡已过期，请重新发起。",
            });
        },
        Math.max(0, this.actionDeadline - Date.now()),
      );
    }
    const question = cards.length
      ? /([^。！？!?\n]{1,60}[?？])\s*$/.exec(r.caption)
      : null;
    const shown = this.data.messages.filter(
      (m) => m.turnId === id && m.blockId,
    );
    const badge = active
      ? active.kind === "ORDER_PREVIEW"
        ? "核价完成 · 待确认"
        : "取消订单 · 待确认"
      : this.data.question === "QUANTITY"
        ? "等待填写份数"
        : this.data.question === "OBJECT"
          ? "等待选择"
          : modeLabel(r.mode);
    const details = {
      badge,
      evidence: r.evidence || [],
      warnings: warnings(r.warnings),
      followUp: question && question.index > 0 ? question[1] : "",
    };
    if (shown.length) {
      if (question && question.index > 0) {
        const textBlock = shown.find((b) => b.text === r.caption);
        if (textBlock)
          textBlock.text = r.caption.slice(0, question.index).trim();
      }
      const matched = new Set<string>();
      for (const block of shown) {
        const verified = block.cards
          ?.map((c) => cards.find((v) => v.id === c.id && v.kind === c.kind))
          .filter((v): v is ReturnType<typeof display> => v != null);
        verified?.forEach((c) => matched.add(c.kind + ":" + c.id));
        this.put(
          {
            ...block,
            cards: verified || [],
            ...(block === shown[shown.length - 1] ? details : {}),
          },
          true,
        );
      }
      const extra = cards.filter((c) => !matched.has(c.kind + ":" + c.id));
      if (!supplement && extra.length)
        this.append({ id: "a" + id, turnId: id, text: "", cards: extra });
      this.flush();
    } else
      this.append({
        turnId: id,
        id: "a" + id,
        text:
          question && question.index > 0
            ? r.caption.slice(0, question.index).trim()
            : r.caption,
        cards: supplement ? [] : cards,
        badge,
        evidence: r.evidence || [],
        warnings: warnings(r.warnings),
        followUp: question && question.index > 0 ? question[1] : "",
      });
    if (
      this.visible &&
      this.data.audioReady &&
      this.data.tts &&
      !this.data.muted &&
      !this.data.recording &&
      !this.data.waiting
    )
      this.channel?.speak(id);
  }
  memory() {
    if (this.data.hasMemory)
      wx.navigateTo({ url: "/package-ai/pages/memory/index" });
  }
  selectOrigin() {
    if (
      !this.data.hasRoute ||
      this.data.pendingTurn ||
      this.data.busy ||
      this.data.checking ||
      this.data.recording ||
      this.data.waiting
    )
      return;
    if (this.data.originLabel) {
      this.origin = { clearOrigin: true };
      this.setData({
        originLabel: "",
        currentAction: "",
        notice: "已清除起点，下次提问时同步。",
      });
      return;
    }
    const selected = this.active;
    const epoch = this.sessionEpoch;
    wx.chooseLocation({
      success: (l) => {
        if (
          this.destroyed ||
          this.token !== session.getToken() ||
          epoch !== this.sessionEpoch ||
          selected !== this.active ||
          this.data.pendingTurn ||
          this.data.crossCity
        )
          return;
        this.origin = {
          originLatitude: l.latitude,
          originLongitude: l.longitude,
          originLabel: (l.name || "自选起点").slice(0, 30),
        };
        this.setData({
          originLabel: this.origin.originLabel,
          currentAction: "",
          notice: this.data.routeTarget
            ? "已选择起点。点击「补查路线」可更新上轮推荐。"
            : "已选择路线起点，发送问题时将附上该位置。",
        });
      },
      fail: (e) => {
        if (!e.errMsg.includes("cancel"))
          this.setData({ notice: "未选择起点，仍可按城市查询。" });
      },
    });
  }
  mapCard(message: string, index: number) {
    const c = this.data.messages.find((m) => m.id === message)?.cards?.[
      Number(index)
    ];
    if (!c?.target || c.longitude == null || c.latitude == null) return;
    wx.openLocation({
      longitude: c.longitude,
      latitude: c.latitude,
      name: c.title,
      fail: () => wx.showToast({ title: "导航打开失败，请重试", icon: "none" }),
    });
  }

  async confirmCard(id: string) {
    if (
      !this.active ||
      this.data.busy ||
      !this.data.ready ||
      this.data.recording ||
      this.data.waiting ||
      this.token !== session.getToken() ||
      !this.data.canTrade ||
      this.data.pendingTurn ||
      Date.now() >= this.actionDeadline ||
      !id ||
      id !== this.data.currentAction ||
      this.data.checking
    )
      return;
    this.channel?.stop();
    this.setData({
      busy: true,
      currentAction: "",
      notice: "",
      checking: id,
      quick: initialQuick(this.source),
    });
    try {
      this.showOutcome(await confirmAction(this.active, id));
    } catch (e) {
      if (
        refusedBeforeExecution(e) ||
        (e instanceof ApiError && [400, 401, 404, 409].includes(e.statusCode))
      ) {
        this.setData({
          checking: "",
          canTrade: false,
          ...(e instanceof ApiError && e.code === "VOICE_DISABLED"
            ? { mode: modeLabel("BASIC") }
            : {}),
          notice:
            e instanceof ApiError && e.code === "VOICE_STALE"
              ? "确认卡已失效，请核对后重新发起。"
              : errorText(e),
        });
      } else await this.readOutcome();
    } finally {
      this.setData({ busy: false });
    }
  }
  async check() {
    if (!this.data.checking || this.data.busy) return;
    this.setData({ busy: true });
    try {
      await this.readOutcome();
    } finally {
      if (!this.destroyed) this.setData({ busy: false });
    }
  }
  async readOutcome() {
    if (!this.data.checking || !this.active || !this.current(this.active))
      return;
    try {
      this.showOutcome(await lookupAction(this.data.checking));
    } catch (e) {
      this.setData({ notice: "提交结果待核对，请稍后再查。" + errorText(e) });
    }
  }
  showOutcome(o: Outcome) {
    if (
      this.destroyed ||
      !this.active ||
      this.token !== session.getToken() ||
      o.actionId !== this.data.checking
    )
      return;
    if (o.status === "PENDING") {
      this.setData({
        currentAction: "",
        notice: "提交结果尚未确定，请稍后核对。不会重复提交。",
      });
      return;
    }
    this.setData({ checking: "", notice: "", quick: suggestions.HOME! });
    if (o.status !== "SUCCEEDED" || !o.orderId) {
      this.setData({ notice: "卡片已失效，请重新查询。" });
      return;
    }
    markOrderChanged(o.orderId);
    this.onOrder?.(o.orderId);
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
  }
  mute() {
    this.setData({ muted: !this.data.muted });
    if (this.data.muted) this.channel?.stop();
  }
  hold(y: number) {
    if (
      !this.data.audioReady ||
      !this.data.asr ||
      (!!this.data.pendingTurn && !this.data.canInterrupt) ||
      this.token !== session.getToken() ||
      this.data.recording ||
      this.data.waiting ||
      (this.data.busy && !this.data.pendingTurn) ||
      this.data.checking
    )
      return;
    this.startY = y;
    this.setData({
      recording: true,
      cancel: false,
      transcript: "",
      notice: "",
    });
    this.channel?.start();
  }
  move(y: number) {
    if (this.data.recording) this.setData({ cancel: this.startY - y > 55 });
  }
  release() {
    if (!this.data.recording) return;
    if (this.data.cancel) {
      this.abort();
      return;
    }
    this.setData({ recording: false, waiting: true });
    this.channel?.end();
  }
  abort() {
    this.channel?.stop();
    this.setData({
      recording: false,
      cancel: false,
      waiting: false,
      transcript: "",
    });
  }
}
let controller: Assistant | undefined;
onAssistantVisibility((foreground) => {
  if (!controller || controller.visible) return;
  if (foreground) controller.observeHiddenTurn();
  else clearTimeout(controller.pollTimer);
});
onAssistantReset(() => {
  controller?.dispose();
  controller = undefined;
});
export function getAssistant() {
  if (!controller?.valid()) {
    controller?.dispose();
    controller = new Assistant();
  }
  return controller;
}
