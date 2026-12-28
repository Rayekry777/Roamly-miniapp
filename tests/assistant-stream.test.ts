import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  TurnDecoder,
  type TurnEvent,
} from "../miniprogram/services/assistant-stream";
import { Assistant } from "../miniprogram/store/assistant";
import { cityStore } from "../miniprogram/store/city";
import {
  readConversation,
  listConversations,
  renameConversation,
  deleteConversation,
  type Conversation,
  type Session,
} from "../miniprogram/services/assistant";
const shop = {
  kind: "SHOP",
  id: "37897371933139193",
  title: "西安凉皮",
  detail: "人均 32 元",
  payAmount: 3200,
};
const opened: Session = {
  sessionId: "session",
  contextVersion: 0,
  audio: false,
  capabilities: [
    "turnProgress",
    "turnEventsV1",
    "interruptV1",
    "historyV1",
    "evidenceCards",
  ],
  mode: "AI",
};
const history: Conversation = {
  conversationId: "archive",
  cityCode: "610100",
  revision: 0,
  title: "两个人的午餐",
  updatedAt: "",
  createdAt: "",
  expiresAt: "",
};
const running = {
  generation: "version",
  turnId: "t",
  status: "RUNNING",
  stage: "SEARCH",
  revision: 1,
  conversationId: "archive",
};
const completed = {
  ...running,
  status: "COMPLETED",
  caption: "建议吃凉皮。",
  cards: [shop],
  mode: "AI",
  contextVersion: 1,
};
const frame = (
  seq: number,
  type: string,
  payload: unknown = {},
  turnId = "t",
  generation = "version",
) => JSON.stringify({ seq, type, payload, turnId, generation }) + "\n";
const first = { blockId: "t-1", ordinal: 1, text: "不辣，适合两个人 🍜" };
const reason = frame(1, "text", first);
const card = frame(2, "card", { ...first, card: shop });
const bytes = (text: string) =>
  new TextEncoder().encode(text).buffer as ArrayBuffer;
describe("按行读取微信分块响应", () => {
  it("逐字节 UTF-8、空行与多行粘连，结束后忽略重复事件", () => {
    const events: TurnEvent[] = [];
    const d = new TurnDecoder("t", "version", 0, (e) => events.push(e));
    for (const v of new Uint8Array(bytes("\r\n" + reason)))
      d.push(new Uint8Array([v]).buffer);
    d.push(bytes(card + card + frame(3, "done") + frame(4, "text", first)));
    d.finish();
    expect(events.map((e) => e.type)).toEqual(["text", "card", "done"]);
    expect(events[0]?.payload).toMatchObject({ text: first.text });
    expect(d.seq).toBe(3);
  });
  it("断点前重播不追加，缺口、错误代次、畸形行不推进游标", () => {
    const d = new TurnDecoder("t", "version", 1, vi.fn());
    d.push(bytes(reason));
    expect(() => d.push(bytes(frame(3, "done")))).toThrow();
    expect(() => d.push(bytes(frame(2, "done", {}, "t", "old")))).toThrow();
    expect(() => d.push(bytes(frame(2, "done", {}, "other")))).toThrow();
    expect(() => d.push(bytes("x".repeat(65537)))).toThrow();
    expect(d.seq).toBe(1);
  });
});
type Mock = {
  code?: string;
  statusCode?: number;
  data?: unknown;
  timeout?: boolean;
};
type Request = {
  method: string;
  url: string;
  data: Record<string, any>;
  header: Record<string, string>;
  success: (result: unknown) => void;
  fail: (error: unknown) => void;
};
let token: string,
  requests: Request[],
  replies: Mock[],
  streams: Array<{
    chunk: (text: string) => void;
    drop: () => void;
    abort: ReturnType<typeof vi.fn>;
  }>;
const reply = (...data: unknown[]) =>
  replies.push(...data.map((data) => ({ data })));
beforeEach(() => {
  vi.useFakeTimers();
  token = "alice";
  requests = [];
  replies = [];
  streams = [];
  vi.stubGlobal("wx", {
    getStorageSync: () => token,
    setStorageSync: vi.fn(),
    nextTick: (fn: () => void) => fn(),
    request(o: Request) {
      requests.push(o);
      if (o.url.includes("/events?")) {
        const abort = vi.fn();
        return {
          abort,
          onChunkReceived: (fn: (d: { data: ArrayBuffer }) => void) =>
            streams.push({
              abort,
              chunk: (text) => fn({ data: bytes(text) }),
              drop: () => o.fail({ errMsg: "断线" }),
            }),
        };
      }
      const result = replies.shift();
      if (!result) throw Error("Unexpected request " + o.url);
      if (result.timeout) o.fail({ errMsg: "timeout" });
      else
        o.success({
          statusCode: result.statusCode || 200,
          data: { code: result.code || "OK", data: result.data },
        });
    },
  });
  cityStore.select({ code: "610100", name: "西安" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function start() {
  const bot = new Assistant();
  bot.visible = true;
  const sink = vi.fn();
  bot.host = sink;
  reply({ ...opened }, { ...history }, running);
  await bot.connect();
  await bot.submit("两个人，一共100元，想吃不辣的", "t");
  expect(requests[1]?.url).toMatch(/\/conversations$/);
  expect(requests[2]?.data).toMatchObject({
    conversationId: "archive",
    expectedRevision: 0,
  });
  expect(requests[3]?.header.Authorization).toBe("Bearer alice");
  expect(requests[3]?.url).toMatch(/\/events\?afterSeq=0$/);
  return { bot, sink };
}
describe("一份会话的渐进呈现与多端同步", () => {
  it("V2 阶段去重，纠正预算与忌口，澄清和反馈编号不产生确认权限", async () => {
    const bot = new Assistant();
    bot.visible = true;
    bot.host = vi.fn();
    reply(
      { ...opened, capabilities: [...opened.capabilities!, "turnEventsV2"] },
      { ...history },
      running,
    );
    await bot.connect();
    await bot.submit("不能吃辣，预算不是100元，是150元", "t");
    expect(bot.data.chips.map((c) => c.label)).toEqual(["预算150元", "不辣"]);
    reply({
      ...completed,
      caption: "要几份？",
      cards: [],
      followUps: ["1份", "2份"],
    });
    streams[0]!.chunk(
      frame(1, "stage", { stage: "PLANNING" }) +
        frame(2, "stage", { stage: "PLANNING" }) +
        frame(3, "stage", { stage: "SEARCH" }) +
        frame(4, "done", {
          filters: {
            budget: "合计150元",
            mildOnly: "不辣",
            keyword: "甜品",
            noCilantro: "不要香菜",
            bogus: "忽略",
          },
          question: "QUANTITY",
          traceId: "ccd04f36-a52c",
        }),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(bot.data.steps).toHaveLength(2);
    expect(bot.data.chips.map((c) => c.label)).toEqual([
      "合计150元",
      "不辣",
      "甜品",
      "不要香菜",
    ]);
    expect(bot.data.question).toBe("QUANTITY");
    expect(bot.data.traceId).toBe("ccd04f36-a52c");
    expect(bot.data.canTrade).toBe(false);
    expect(bot.data.currentAction).toBe("");
  });
  it("比较任务只发送来源，按原编号查询后只追加一次", async () => {
    const bot = new Assistant();
    bot.visible = true;
    bot.host = vi.fn();
    const p = { ...shop, kind: "PRODUCT" };
    reply(
      { ...opened, capabilities: [...opened.capabilities!, "comparisonV1"] },
      { ...history },
      { ...completed, cards: [p, { ...p, id: "2" }] },
    );
    await bot.connect();
    await bot.submit("套餐", "t");
    expect(bot.data.compareTarget).toBe("t");
    reply(
      { turnId: "t", status: "RUNNING", summaries: [] },
      { turnId: "t", status: "COMPLETED", summaries: ["套餐核算", "路程核验"] },
    );
    await bot.compare();
    await vi.advanceTimersByTimeAsync(550);
    expect(requests[3]?.url).toMatch(/comparisons\/t$/);
    expect(requests[4]?.url).toBe(requests[3]?.url);
    expect(bot.data.messages.filter((m) => m.id === "compare-t")).toHaveLength(
      1,
    );
    expect(bot.data.comparing).toBe(false);
  });
  it("补查先刷新原卡再追加总结，不采纳其他轮次的路线", async () => {
    const bot = new Assistant();
    bot.visible = true;
    bot.host = vi.fn();
    reply(
      { ...opened, capabilities: [...opened.capabilities!, "routePatchV1"] },
      { ...history },
      completed,
    );
    await bot.connect();
    await bot.submit("找小吃", "t");
    bot.origin = {
      originLabel: "钟楼",
      originLatitude: 34,
      originLongitude: 108,
    };
    reply({ ...running, turnId: "r" });
    await bot.submit("补查上轮推荐的路线", "r", false, "t");
    const patches = [
      {
        ...shop,
        longitude: 108.1,
        latitude: 34.1,
        routeMeters: 550,
        routeSeconds: 480,
        originLabel: "钟楼",
        travelMode: "WALK",
      },
    ];
    streams[0]!.chunk(
      frame(1, "routePatch", { sourceTurnId: "wrong", patches }, "r"),
    );
    expect(bot.data.messages[1]?.cards?.[0]?.route).toBe("");
    streams[0]!.chunk(
      frame(2, "routePatch", { sourceTurnId: "t", patches }, "r"),
    );
    expect(bot.data.messages[1]?.cards?.[0]?.route).toContain("8分钟");
    expect(bot.data.messages.length).toBe(3);
    reply({
      ...completed,
      turnId: "r",
      contextVersion: 2,
      cards: patches,
      caption: "已补充路线",
    });
    streams[0]!.chunk(
      frame(
        3,
        "text",
        { blockId: "r-1", ordinal: 1, text: "已补充路线" },
        "r",
      ) + frame(4, "done", {}, "r"),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(
      bot.data.messages.filter((m) => m.text === "已补充路线"),
    ).toHaveLength(1);
    expect(bot.data.messages.flatMap((m) => m.cards || [])).toHaveLength(1);
    expect(bot.data.pendingTurn).toBe("");
  });
  it("起点补查只更新上轮卡片路线，不改价格、不生成交易按钮、不重复展示", async () => {
    const bot = new Assistant();
    bot.visible = true;
    bot.host = vi.fn();
    reply(
      { ...opened, capabilities: [...opened.capabilities!, "routePatchV1"] },
      { ...history },
      completed,
    );
    await bot.connect();
    await bot.submit("找小吃", "t");
    expect(bot.data.routeTarget).toBe("t");
    bot.origin = {
      originLabel: "钟楼",
      originLatitude: 34,
      originLongitude: 108,
    };
    bot.data.originLabel = "钟楼";
    bot.data.draft = "保留草稿";
    reply({
      ...completed,
      turnId: undefined,
      revision: 2,
      contextVersion: 2,
      caption: "已补充路线",
      cards: [
        {
          ...shop,
          longitude: 108.1,
          latitude: 34.1,
          routeMeters: 550,
          routeSeconds: 480,
          originLabel: "钟楼",
          travelMode: "WALK",
          payAmount: 1,
          actionId: "invalid",
        },
      ],
    });
    await bot.supplementRoutes();
    expect(requests[requests.length - 1]?.data).toMatchObject({
      routeSourceTurnId: "t",
      contextVersion: 1,
    });
    const cards = bot.data.messages.flatMap((m) => m.cards || []);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.route).toContain("8分钟");
    expect(cards[0]?.payAmount).toBe(3200);
    expect(cards[0]?.actionId).toBe("");
    expect(bot.data.messages[bot.data.messages.length - 1]?.text).toBe(
      "已补充路线",
    );
    expect(bot.data.draft).toBe("保留草稿");
  });
  it("第二家尚未到达，第一家已经可打开，追问保留已展示部分并打断旧轮", async () => {
    const { bot, sink } = await start();
    streams[0]!.chunk(reason + card);
    await vi.advanceTimersByTimeAsync(60);
    expect(bot.data.pendingTurn).toBe("t");
    expect(
      bot.data.messages[bot.data.messages.length - 1]?.cards?.[0]?.url,
    ).toContain(shop.id);
    expect(
      sink.mock.calls.some(
        ([patch]) => patch["messages[1]"]?.text === first.text,
      ),
    ).toBe(true);
    bot.removeChip("mildOnly");
    reply({
      ...completed,
      revision: 2,
      turnId: "next",
      caption: "人均 32 元。",
    });
    await bot.submit("这家两个人一百元够吗", "next");
    expect(requests[requests.length - 1]?.data).toMatchObject({
      supersedesTurnId: "t",
      seenSeq: 2,
      contextVersion: 0,
      expectedRevision: 1,
      removedConditions: ["mildOnly"],
    });
    expect(streams[0]?.abort).toHaveBeenCalledOnce();
    streams[0]!.chunk(
      frame(3, "text", { ...first, blockId: "late", text: "迟到" }),
    );
    expect(JSON.stringify(bot.data.messages)).not.toContain("迟到");
    expect(bot.data.messages[1]?.stopped).toBe(true);
    expect(bot.data.messages[bot.data.messages.length - 1]?.text).toBe(
      "人均 32 元。",
    );
  });
  it("掉线从连续序号补读，结束后只 GET 原结果，保留卡片且不重复渲染", async () => {
    const { bot } = await start();
    streams[0]!.chunk(reason);
    streams[0]!.chunk(frame(3, "done"));
    await vi.advanceTimersByTimeAsync(410);
    expect(requests[requests.length - 1]?.url).toContain("afterSeq=1");
    reply(completed);
    streams[1]!.chunk(reason + card + frame(3, "done"));
    await vi.advanceTimersByTimeAsync(100);
    expect(
      requests.filter((r) => r.method === "POST" && r.url.endsWith("/turns")),
    ).toHaveLength(1);
    expect(requests[requests.length - 1]?.url).toMatch(/turns\/t$/);
    expect(bot.data.messages).toHaveLength(2);
    expect(bot.data.pendingTurn).toBe("");
    expect(bot.data.messages[1]?.cards).toHaveLength(1);
    expect(bot.active?.contextVersion).toBe(1);
  });
  it("V2 收起后按原游标恢复反馈编号、澄清和卡片，期间不重复轮询", async () => {
    const bot = new Assistant();
    bot.visible = true;
    const sink = vi.fn();
    bot.host = sink;
    reply(
      { ...opened, capabilities: [...opened.capabilities!, "turnEventsV2"] },
      { ...history },
      running,
    );
    await bot.connect();
    await bot.submit("我要这个", "t");
    streams[0]!.chunk(reason);
    bot.detach(sink);
    reply({ ...completed, seq: 3 });
    await vi.advanceTimersByTimeAsync(10000);
    expect(requests).toHaveLength(5);
    bot.attach(
      vi.fn(),
      { type: "SHOP", id: shop.id, title: shop.title },
      vi.fn(),
    );
    expect(requests[requests.length - 1]?.url).toMatch(/afterSeq=1$/);
    reply({ ...completed, seq: 3 });
    streams[1]!.chunk(
      card +
        frame(3, "done", {
          filters: { people: "2人" },
          question: "QUANTITY",
          traceId: "ccd04f36-a52c",
        }),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(bot.data.pendingTurn).toBe("");
    expect(bot.data.messages).toHaveLength(2);
    expect(bot.data.messages[1]?.cards).toHaveLength(1);
    expect(bot.data.traceId).toBe("ccd04f36-a52c");
    expect(bot.data.question).toBe("QUANTITY");
    expect(bot.data.chips).toEqual([{ key: "people", label: "2人" }]);
    expect(requests.filter((r) => r.url.endsWith("/turns"))).toHaveLength(1);
  });
  it("收起后只读查询结果并提醒，重新打开不重复问", async () => {
    const { observeAssistantStatus } =
      await import("../miniprogram/store/assistant-lifecycle");
    const { bot, sink } = await start();
    const states: string[] = [];
    const off = observeAssistantStatus((status) => states.push(status));
    bot.detach(sink);
    reply(completed);
    await vi.advanceTimersByTimeAsync(2100);
    expect(requests[requests.length - 1]?.method).toBe("GET");
    expect(states).toContain("查询中");
    expect(states).toContain("有新结果");
    expect(bot.data.pendingTurn).toBe("");
    bot.attach(
      vi.fn(),
      { type: "SHOP", id: shop.id, title: shop.title },
      vi.fn(),
    );
    expect(states[states.length - 1]).toBe("");
    expect(
      requests.filter((r) => r.method === "POST" && r.url.endsWith("/turns")),
    ).toHaveLength(1);
    off();
  });
  it("收起保留草稿，重新打开只订阅原轮，停止不删除整个会话", async () => {
    const { bot, sink } = await start();
    streams[0]!.chunk(reason + card);
    bot.setData({ draft: "我要继续问" });
    bot.detach(sink);
    bot.attach(
      vi.fn(),
      { type: "SHOP", id: shop.id, title: shop.title },
      vi.fn(),
    );
    expect(requests[requests.length - 1]?.url).toMatch(/afterSeq=2$/);
    expect(bot.data.draft).toBe("我要继续问");
    reply({ ...running, status: "CANCELLED", contextVersion: 1 });
    await bot.stop();
    expect(requests[requests.length - 1]?.data).toEqual({
      generation: "version",
      seenSeq: 2,
    });
    expect(bot.data.pendingTurn).toBe("");
    expect(requests.some((r) => r.method === "DELETE")).toBe(false);
    expect(bot.data.pageLabel).toBe(shop.title);
    reply({ ...completed, turnId: "more", contextVersion: 2, revision: 2 });
    await bot.submit("这家评分如何", "more");
    expect(requests[requests.length - 1]?.data.pageContext).toEqual({
      sourceType: "SHOP",
      sourceId: shop.id,
    });
  });
  it("历史续聊建立新短会话，旧确认卡只读，按游标加载历史", async () => {
    const bot = new Assistant();
    const c = { ...history, revision: 9 };
    reply(
      {
        conversation: c,
        nextBefore: 5,
        items: [
          {
            messageId: "msg",
            role: "ASSISTANT",
            text: "旧卡",
            cards: [
              {
                kind: "ORDER_PREVIEW",
                actionId: "old",
                expiresAt: "2099-01-01",
                id: "x",
              },
            ],
          },
        ],
      },
      opened,
    );
    await bot.restore(c.conversationId);
    expect(requests[1]?.data).toMatchObject({
      conversationId: "archive",
      expectedRevision: 9,
    });
    expect(bot.data.messages[0]?.cards?.[0]?.actionId).toBe("");
    await bot.confirmCard("old");
    expect(requests).toHaveLength(2);
    reply({
      conversation: c,
      items: [{ messageId: "first", role: "USER", text: "开头", cards: [] }],
    });
    await bot.older();
    expect(requests[requests.length - 1]?.data.before).toBe(5);
    expect(bot.data.messages.map((m) => m.text)).toEqual(["开头", "旧卡"]);
  });
  it("跨端版本冲突时重新读取历史，原输入仍可编辑，禁止自动重发", async () => {
    const bot = new Assistant();
    reply(opened, history);
    await bot.connect();
    replies.push({ code: "CONVERSATION_CONFLICT", statusCode: 409 });
    reply(
      true,
      { conversation: { ...history, revision: 4 }, items: [] },
      opened,
    );
    await bot.submit("想吃面", "t");
    expect(requests.filter((r) => r.url.endsWith("/turns"))).toHaveLength(1);
    expect(bot.data.draft).toBe("想吃面");
    expect(bot.conversation?.revision).toBe(4);
  });
  it("分页、重命名和删除附带本人读取版本", async () => {
    reply({ items: [], nextCursor: "next" }, { items: [] }, history, true);
    await listConversations("cursor");
    await readConversation("archive", 30);
    await renameConversation(history, "周末");
    await deleteConversation(history);
    expect(requests[0]?.data.cursor).toBe("cursor");
    expect(requests[1]?.data).toMatchObject({ before: 30 });
    expect(requests[2]?.data).toEqual({ title: "周末", expectedRevision: 0 });
    expect(requests[3]?.url).toContain("?expectedRevision=0");
  });
});

describe("运行时隔离", () => {
  it("多处唤起保留草稿和原轮，切账号取消订阅并忽略迟到数据", async () => {
    const { getAssistant } = await import("../miniprogram/store/assistant");
    const { resetAssistant } =
      await import("../miniprogram/store/assistant-lifecycle");
    const shared = getAssistant(),
      sinkA = vi.fn(),
      sinkB = vi.fn();
    const page = { type: "SHOP", id: shop.id, title: shop.title };
    reply({ ...opened }, { ...history }, running);
    shared.attach(sinkA, page, vi.fn());
    await vi.advanceTimersByTimeAsync(1);
    await shared.submit("来点推荐", "t");
    streams[0]!.chunk(reason + card);
    shared.setData({ draft: "原来的草稿" });
    shared.detach(sinkA);
    shared.attach(sinkB, { type: "", id: "", title: "" }, vi.fn());
    expect(getAssistant().data.draft).toBe("原来的草稿");
    expect(getAssistant().data.pageLabel).toBe("");
    expect(requests.filter((r) => r.url.endsWith("/sessions"))).toHaveLength(1);
    expect(streams[0]!.abort).toHaveBeenCalledOnce();
    resetAssistant();
    token = "bob";
    streams[1]!.chunk(frame(3, "text", { ...first, text: "上一人的草稿" }));
    expect(shared.data.messages).toEqual([]);
    expect(getAssistant().data.draft).toBe("");
    expect(streams[1]!.abort).toHaveBeenCalledOnce();
    resetAssistant();
  });
  it("旧设备不支持分块时直接回查同一轮，不再发起推理", async () => {
    const previous = wx.request;
    vi.stubGlobal("wx", {
      ...wx,
      request: (o: Request) =>
        o.url.includes("/events?") ? { abort: vi.fn() } : previous(o as any),
    });
    const bot = new Assistant();
    bot.visible = true;
    reply({ ...opened }, { ...history }, running, completed);
    await bot.connect();
    await bot.submit("今天去哪儿", "t");
    await vi.advanceTimersByTimeAsync(100);
    expect(requests.filter((r) => r.url.endsWith("/turns"))).toHaveLength(1);
    expect(requests[requests.length - 1]?.method).toBe("GET");
    expect(bot.data.messages[1]?.cards?.[0]?.id).toBe(shop.id);
  });
  it("跨城打开时只读历史，明确选择原城市后才可继续，不带本地坐标", async () => {
    cityStore.select({ name: "杭州", code: "330100" });
    const bot = new Assistant();
    reply({ conversation: history, items: [] }, { ...opened });
    await bot.restore("archive");
    expect(bot.data.crossCity).toBe("杭州");
    expect(requests).toHaveLength(1);
    bot.continueHere();
    await vi.advanceTimersByTimeAsync(20);
    expect(requests[1]?.data.cityCode).toBe("610100");
    expect(requests[1]?.data).not.toHaveProperty("longitude");
    expect(bot.data.ready).toBe(true);
  });
  it("旧页面引用可以移除，停止按钮重复点击只发一次取消", async () => {
    const { bot } = await start();
    bot.setData({ pageLabel: "原店" });
    bot.removeChip("source");
    reply({ ...running, status: "CANCELLED", contextVersion: 1 });
    await Promise.all([bot.stop(), bot.stop()]);
    expect(requests.filter((r) => r.url.endsWith("/cancel"))).toHaveLength(1);
    reply({ ...completed, turnId: "again", contextVersion: 2, revision: 2 });
    await bot.submit("换一家", "again");
    expect(requests[requests.length - 1]?.data.removedConditions).toEqual([
      "source",
    ]);
    expect(requests[requests.length - 1]?.data).not.toHaveProperty(
      "pageContext",
    );
  });
});

describe("提交回执尚未到达", () => {
  async function pendingTurn() {
    const bot = new Assistant();
    bot.visible = true;
    reply({ ...opened }, { ...history });
    await bot.connect();
    let pending: Request | undefined;
    const previous = wx.request;
    vi.stubGlobal("wx", {
      ...wx,
      request: (o: Request) => {
        if (o.data?.turnId === "old") {
          pending = o;
          return {};
        }
        return previous(o as any);
      },
    });
    const sent = bot.submit("想吃烤肉", "old");
    await vi.advanceTimersByTimeAsync(1);
    expect(pending).toBeDefined();
    const resolve = async () => {
      pending!.success({
        statusCode: 200,
        data: { data: { ...running, turnId: "old" } },
      });
      await sent;
    };
    return { bot, resolve };
  }
  it("直接使用原编号切换，不等旧轮网络请求完成", async () => {
    const { bot, resolve } = await pendingTurn();
    reply({ ...completed, turnId: "new", revision: 2 });
    await bot.submit("换成不辣的", "new");
    expect(requests[requests.length - 1]?.data).toMatchObject({
      seenSeq: 0,
      supersedesTurnId: "old",
      turnId: "new",
      expectedRevision: 0,
    });
    await resolve();
    expect(streams).toHaveLength(0);
    expect(bot.data.pendingTurn).toBe("");
    expect(bot.data.messages[0]?.stopped).toBe(true);
  });
  it("显式停止时只发送 seenSeq=0，忽略迟到的受理回执", async () => {
    const { bot, resolve } = await pendingTurn();
    reply({
      ...running,
      turnId: "old",
      status: "CANCELLED",
      contextVersion: 1,
    });
    await bot.stop();
    expect(requests[requests.length - 1]?.data).toEqual({ seenSeq: 0 });
    await resolve();
    expect(streams).toHaveLength(0);
    expect(bot.data.pendingTurn).toBe("");
  });
});

it("连续打断二十轮时每轮只订阅一次，所有已中止连接的迟到片段均被忽略", async () => {
  const { bot } = await start();
  for (let n = 0; n < 20; n++) {
    const id = n ? "turn-" + n : "t",
      next = "turn-" + (n + 1);
    const old = streams[n]!;
    old.chunk(
      frame(
        1,
        "text",
        { ...first, blockId: id + "-1", text: "第" + n + "轮" },
        id,
      ),
    );
    await vi.advanceTimersByTimeAsync(60);
    expect(bot.data.pendingTurn).toBe(id);
    reply({ ...running, turnId: next, revision: n + 2 });
    await bot.submit("继续查看第" + (n + 1) + "个建议", next);
    expect(old.abort).toHaveBeenCalledTimes(1);
    old.chunk(
      frame(2, "text", { ...first, blockId: id + "-2", text: "过时消息" }, id),
    );
    expect(bot.data.pendingTurn).toBe(next);
  }
  expect(streams).toHaveLength(21);
  expect(JSON.stringify(bot.data.messages)).not.toContain("过时消息");
});
