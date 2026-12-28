import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activePreview,
  audioFeatures,
  display,
  followUps,
  type Card,
  type Reply,
  type Session,
} from "../miniprogram/services/assistant";
import { AudioChannel } from "../miniprogram/services/assistant-audio";
import {
  observeDetail,
  favoriteShop,
  updateMemory,
  removeMemory,
  clearMemory,
  setLearning,
} from "../miniprogram/services/assistant-profile";

const preview: Card = {
  kind: "ORDER_PREVIEW",
  id: "2",
  title: "双人餐",
  detail: "两人一份",
  payAmount: 9600,
  expiresAt: "2099-01-01T00:00:00Z",
  actionId: "intent",
};
const completed: Reply = {
  status: "COMPLETED",
  turnId: "turn",
  mode: "AI",
  caption: "核对后点击确认",
  cards: [preview],
  canTrade: true,
  activeActionId: "intent",
  contextVersion: 1,
};
const opened: Session = {
  sessionId: "sid",
  audio: false,
  capabilities: [
    "turnProgress",
    "evidenceCards",
    "memory",
    "audioCapabilities",
  ],
  contextVersion: 0,
  mode: "AI",
};
type ResponseMock = { statusCode?: number; data?: any; timeout?: boolean };
let responses: ResponseMock[];
let token: string;
let requests: Array<{ path: string; method: string; body: any }>;
beforeEach(() => {
  vi.useFakeTimers();
  token = "alice";
  responses = [];
  requests = [];
  vi.stubGlobal("wx", {
    getStorageSync: () => token,
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    nextTick: (cb: () => void) => cb(),
    navigateBack: vi.fn(),
    request: (o: any) => {
      requests.push({
        path: o.url.split("/v1/voice")[1],
        method: o.method,
        body: o.data,
      });
      const response = responses.shift();
      if (!response) throw Error("收到意外请求");
      if (response.timeout) o.fail({ errMsg: "request:fail timeout" });
      else
        o.success({
          statusCode: response.statusCode || 200,
          data: response.statusCode
            ? response.data
            : { code: "OK", data: response.data },
        });
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function chat(s: Session = opened) {
  vi.resetModules();
  const { Assistant } = await import("../miniprogram/store/assistant");
  const page: any = new Assistant();
  page.visible = true;
  page.token = token;
  responses.push({ data: { ...s } });
  await page.connect();
  return page;
}
describe("助手对话端到端离线契约", () => {
  it("自选路线起点可以明确清除，天气查询不自动请求新位置", async () => {
    const page = await chat();
    const chooseLocation = vi.fn(({ success }) =>
      success({ name: "钟楼", latitude: 34.26, longitude: 108.94 }),
    );
    vi.stubGlobal("wx", { ...wx, chooseLocation });
    const answer = {
      ...completed,
      activeActionId: undefined,
      cards: [],
      mode: "BASIC",
    };
    responses.push(
      { data: answer },
      { data: { ...answer, turnId: "2", contextVersion: 2 } },
      { data: { ...answer, turnId: "3", contextVersion: 3 } },
    );
    page.selectOrigin();
    await page.submit("步行去第一家", "turn");
    page.selectOrigin();
    await page.submit("不想走路了", "2");
    await page.submit("最近天气怎么样", "3");
    expect(chooseLocation).toHaveBeenCalledTimes(1);
    expect(requests[1]?.body).toMatchObject({
      originLabel: "钟楼",
      originLongitude: 108.94,
      originLatitude: 34.26,
    });
    expect(requests[2]?.body).toMatchObject({ clearOrigin: true });
    expect(requests[2]?.body).not.toHaveProperty("originLongitude");
    expect(requests[3]?.body).not.toHaveProperty("clearOrigin");
  });
  it("仅显示有证据的套餐属性，追问排在推荐卡片之后", async () => {
    const page = await chat();
    const product = {
      ...preview,
      kind: "PRODUCT",
      actionId: undefined,
      minPeople: 2,
      maxPeople: 3,
      spiceLevel: "NONE",
      servingTemperature: "HOT",
    };
    responses.push({
      data: {
        ...completed,
        caption: "推荐双人热食。预算是人均还是合计？",
        cards: [product],
        followUps: ["人均", "合计"],
      },
    });
    await page.submit("不吃辣", "turn");
    expect(page.data.messages[1]).toMatchObject({
      text: "推荐双人热食。",
      followUp: "预算是人均还是合计？",
    });
    expect(page.data.messages[1].cards[0].dining).toBe(
      "2–3 人适用 · 不辣 · 热食",
    );
    expect(
      display({ ...preview, kind: "PRODUCT", spiceLevel: "UNKNOWN" }).dining,
    ).toBe("");
    expect(page.data.quick).toEqual(["人均", "合计"]);
  });
  it("会话冲突仅同步原会话，限流不主动重试", async () => {
    const page = await chat();
    responses.push(
      { statusCode: 409, data: { code: "VOICE_STALE", message: "需要同步" } },
      { data: { ...opened, contextVersion: 3 } },
      { statusCode: 429, data: { code: "VOICE_LIMIT", message: "请稍后再试" } },
    );
    await page.submit("第一家", "turn");
    expect(requests[2]).toMatchObject({
      path: "/sessions",
      body: { sessionId: "sid" },
    });
    await page.submit("第二家", "turn2");
    await vi.advanceTimersByTimeAsync(30000);
    expect(requests).toHaveLength(4);
    expect(page.data.ready).toBe(true);
    expect(page.data.notice).toContain("稍后");
  });
  it("协商能力，复用一个进度条与一个轮次，完成后才更新版本", async () => {
    const page = await chat();
    expect(requests[0]?.body.clientCapabilities).toEqual([
      ...opened.capabilities!,
      "turnEventsV1",
      "interruptV1",
      "historyV1",
      "routePatchV1",
      "comparisonV1",
      "turnEventsV2",
    ]);
    const stage = {
      status: "RUNNING",
      caption: "正在查询",
      stage: "WEATHER",
      turnId: "turn",
      pollAfterMs: 800,
    };
    responses.push(
      { data: stage },
      { data: { ...stage, stage: "SEARCH" } },
      {
        data: {
          ...completed,
          mode: "BASIC",
          warnings: ["天气暂不可用"],
          evidence: ["平台门店"],
        },
      },
    );
    await page.submit("最近天气推荐吃什么", "turn");
    expect(page.data.progress).toContain("天气");
    expect(page.active.contextVersion).toBe(0);
    await vi.advanceTimersByTimeAsync(800);
    expect(page.data.progress).toContain("门店");
    await vi.advanceTimersByTimeAsync(800);
    expect(requests.slice(1).map((r) => [r.method, r.path])).toEqual([
      ["POST", "/sessions/sid/turns"],
      ["GET", "/sessions/sid/turns/turn"],
      ["GET", "/sessions/sid/turns/turn"],
    ]);
    expect(page.active.contextVersion).toBe(1);
    expect(page.data.mode).toBe("基础查询");
    expect(page.data.currentAction).toBe("");
    expect(page.data.messages).toHaveLength(2);
    expect(page.data.messages[1].evidence).toEqual(["平台门店"]);
    expect(page.data.messages[1].warnings).toEqual(["天气暂不可用"]);
  });
  it("超时不重发，切后台暂停轮询，恢复查询原轮次，失败停止", async () => {
    const page = await chat();
    responses.push(
      { timeout: true },
      { data: { turnId: "turn", status: "FAILED", caption: "暂时未取得结果" } },
    );
    await page.submit("两个人，人均50元", "turn");
    page.onHide();
    await vi.advanceTimersByTimeAsync(5000);
    expect(requests).toHaveLength(2);
    page.onShow();
    await vi.advanceTimersByTimeAsync(10000);
    expect(requests).toHaveLength(3);
    expect(requests[2]).toMatchObject({
      method: "GET",
      path: "/sessions/sid/turns/turn",
    });
    expect(page.data.pendingTurn).toBe("");
    expect(page.data.notice).toContain("暂时");
    expect(page.active.contextVersion).toBe(0);
  });
  it("离开页面后无模型重发，换账号时清除会话与私有回复", async () => {
    const page = await chat();
    responses.push({
      data: { status: "RUNNING", stage: "SEARCH", turnId: "turn" },
    });
    await page.submit("找一家店", "turn");
    token = "bob";
    page.onShow();
    await vi.advanceTimersByTimeAsync(3000);
    expect(page.data.messages).toEqual([]);
    expect(page.active).toBeUndefined();
    expect(requests).toHaveLength(2);
  });
  it("兼容无能力字段的同步回复，旧服务不会标成 AI 或确认交易", async () => {
    const page = await chat({
      sessionId: "old",
      contextVersion: 0,
      audio: false,
    });
    responses.push({
      data: { caption: "旧结果", cards: [preview], contextVersion: 1 },
    });
    await page.submit("买第二个", "turn");
    expect(page.data.mode).toBe("助手查询");
    expect(page.data.hasMemory).toBe(false);
    expect(page.data.currentAction).toBe("");
    expect(requests).toHaveLength(2);
  });
  it("语音确认不触发交易，服务明确保留原卡时不能延长有效期，模式降级即关卡", async () => {
    const page = await chat();
    const original = {
      ...completed,
      cards: [
        { ...preview, expiresAt: new Date(Date.now() + 120000).toISOString() },
      ],
    };
    const reminder = {
      ...original,
      turnId: "turn2",
      cards: [],
      contextVersion: 2,
      caption: "请点击有效确认卡。",
    };
    responses.push(
      { data: original },
      { data: reminder },
      {
        data: {
          ...reminder,
          turnId: "turn3",
          mode: "BASIC",
          contextVersion: 3,
        },
      },
    );
    await page.submit("买第二个", "turn");
    expect(page.data.quick).toEqual(["修改份数", "算了"]);
    expect(page.data.messages.at(-1)?.badge).toBe("核价完成 · 待确认");
    const deadline = page.actionDeadline;
    await vi.advanceTimersByTimeAsync(20000);
    await page.submit("确认下单", "turn2");
    expect(page.data.currentAction).toBe("intent");
    expect(page.actionDeadline).toBe(deadline);
    await page.submit("确认下单", "turn3");
    expect(page.data.currentAction).toBe("");
    expect(requests.some((r) => r.path.includes("/actions/"))).toBe(false);
  });
  it.each([
    { statusCode: 503, code: "VOICE_DISABLED" },
    { statusCode: 429, code: "VOICE_LIMIT" },
    { statusCode: 409, code: "VOICE_STALE" },
  ])(
    "确认时明确拒绝 $code 后关闭旧卡并允许继续查询",
    async ({ statusCode, code }) => {
      const page = await chat();
      responses.push(
        { data: completed },
        { statusCode, data: { code, message: "已明确拒绝" } },
        {
          data: {
            ...completed,
            turnId: "next",
            contextVersion: 2,
            mode: "BASIC",
            cards: [],
            activeActionId: undefined,
            canTrade: false,
          },
        },
      );
      await page.submit("买第二个", "turn");
      const e = { currentTarget: { dataset: { action: "intent" } } };
      await page.confirmCard(e.currentTarget.dataset.action);
      expect(page.data).toMatchObject({
        checking: "",
        busy: false,
        currentAction: "",
        canTrade: false,
        notice:
          code === "VOICE_STALE"
            ? "确认卡已失效，请核对后重新发起。"
            : "已明确拒绝",
      });
      if (code === "VOICE_DISABLED") expect(page.data.mode).toBe("基础查询");
      await page.confirmCard(e.currentTarget.dataset.action);
      await page.submit("查订单", "next");
      expect(
        requests
          .filter((r) => r.path.includes("/actions/"))
          .map((r) => r.method),
      ).toEqual(["POST"]);
      expect(page.active.contextVersion).toBe(2);
    },
  );
  it("预览请求明确被拒绝后恢复输入，不查询不存在的轮次", async () => {
    const page = await chat();
    responses.push({
      statusCode: 503,
      data: { code: "VOICE_DISABLED", message: "交易暂不可用" },
    });
    await page.submit("买第二个", "turn");
    await vi.advanceTimersByTimeAsync(3000);
    expect(page.data).toMatchObject({
      pendingTurn: "",
      ready: true,
      busy: false,
      draft: "买第二个",
      mode: "基础查询",
      canTrade: false,
      notice: "交易暂不可用",
    });
    expect(requests).toHaveLength(2);
  });
  it("网关 503 结果未知，查询时限流仍保留原操作编号", async () => {
    const page = await chat();
    responses.push(
      { data: completed },
      { statusCode: 503, data: { code: "GATEWAY_UNAVAILABLE" } },
      { statusCode: 429, data: { code: "VOICE_LIMIT" } },
      { data: { actionId: "intent", status: "PENDING" } },
    );
    await page.submit("买第二个", "turn");
    const e = { currentTarget: { dataset: { action: "intent" } } };
    await page.confirmCard(e.currentTarget.dataset.action);
    expect(page.data.checking).toBe("intent");
    await page.confirmCard(e.currentTarget.dataset.action);
    await page.check();
    expect(page.data.checking).toBe("intent");
    expect(requests.slice(2).map((r) => r.method)).toEqual([
      "POST",
      "GET",
      "GET",
    ]);
  });
  it("点击后结果未知仅回查，重复点击与 PENDING 不能再次提交", async () => {
    const page = await chat();
    responses.push(
      { data: completed },
      { timeout: true },
      { data: { actionId: "intent", status: "PENDING" } },
      {
        data: {
          actionId: "intent",
          status: "SUCCEEDED",
          orderId: "92",
          orderStatus: "PENDING_PAYMENT",
        },
      },
    );
    await page.submit("买第二个", "turn");
    expect(page.data.currentAction).toBe("intent");
    const e = { currentTarget: { dataset: { action: "intent" } } };
    await Promise.all([
      page.confirmCard(e.currentTarget.dataset.action),
      page.confirmCard(e.currentTarget.dataset.action),
    ]);
    expect(page.data.currentAction).toBe("");
    expect(page.data.checking).toBe("intent");
    await page.confirmCard(e.currentTarget.dataset.action);
    await page.check();
    expect(requests.slice(2).map((r) => r.method)).toEqual([
      "POST",
      "GET",
      "GET",
    ]);
    expect(page.data.messages[2].text).toContain("手动支付");
  });
  it("过期、降级、未获交易权限、非交易卡或不匹配操作拒绝提交", () => {
    expect(activePreview(completed)).toEqual(preview);
    for (const patch of [
      { mode: "BASIC" },
      { canTrade: false },
      { activeActionId: "different" },
      { cards: [preview, preview] },
      { status: "RUNNING" },
    ])
      expect(
        activePreview({ ...completed, ...patch } as Reply),
      ).toBeUndefined();
    expect(
      activePreview(completed, Date.parse(preview.expiresAt!)),
    ).toBeUndefined();
    expect(display({ ...preview, kind: "SHOP" })).toMatchObject({
      button: "",
      actionId: "",
    });
    expect(
      followUps(["查看评价", "确认取消订单", "买第二个", "去支付"]),
    ).toEqual(["查看评价"]);
  });
  it("只有具备起点、终点、距离及用时的路线才显示预计到达时间", () => {
    const c: Card = {
      ...preview,
      kind: "SHOP",
      latitude: 34,
      longitude: 108,
      travelMode: "WALK",
      originLabel: "钟楼",
      routeMeters: 520,
      routeSeconds: 421,
    };
    expect(display(c).route).toContain("从钟楼出发 · 步行约8分钟");
    expect(display({ ...c, originLabel: undefined }).route).toBe("");
    expect(display({ ...c, longitude: undefined }).target).toBe(false);
  });
});
describe("记忆与收藏权限", () => {
  it("编辑版本冲突时展示最新值，取消清空不提交删除", async () => {
    vi.resetModules();
    let page: any;
    vi.stubGlobal("Page", (p: any) => {
      page = p;
    });
    vi.stubGlobal("wx", {
      ...wx,
      showModal: ({ success }: any) => success({ confirm: false }),
    });
    await import("../miniprogram/package-ai/pages/memory/index");
    page.setData = (patch: any) => Object.assign(page.data, patch);
    page.token = token;
    const item = {
      id: "taste",
      label: "口味",
      value: "清淡",
      options: ["清淡", "不辣"],
      updatedAt: "2026-12-01T00:00:00Z",
      source: "我的修改",
      version: 1,
    };
    responses.push(
      { data: { version: 2, learningEnabled: true, items: [item] } },
      { statusCode: 409, data: { message: "过期" } },
      {
        data: {
          version: 3,
          learningEnabled: false,
          items: [{ ...item, value: "不辣" }],
        },
      },
    );
    await page.refresh();
    page.toggleLearning();
    await vi.advanceTimersByTimeAsync(0);
    expect(page.data.profile.version).toBe(3);
    expect(page.data.error).toContain("记忆已更新");
    await page.clear();
    expect(requests.map((x) => x.method)).toEqual(["GET", "PUT", "GET"]);
  });
  it("所有变更带顶层版本，收藏支持撤销，只有启用学习才提交浏览", async () => {
    const profile = { learningEnabled: false, version: 9, items: [] };
    responses.push(
      ...[
        profile,
        profile,
        profile,
        profile,
        { shopIds: ["101"] },
        { shopIds: [] },
        profile,
        { shopIds: [] },
        { ...profile, learningEnabled: true },
        { accepted: true },
      ].map((data) => ({ data })),
    );
    await updateMemory("a/b", 9, "清淡");
    await removeMemory("a/b", 10);
    await setLearning(11, false);
    await clearMemory(12);
    await favoriteShop("101", true);
    await favoriteShop("101", false);
    await observeDetail("SHOP", "101", "v1", () => true);
    await observeDetail("PRODUCT", "10", "v2", () => true);
    expect(requests.slice(0, 6).map((r) => r.method + " " + r.path)).toEqual([
      "PUT /memories/a%2Fb",
      "DELETE /memories/a%2Fb?version=10",
      "PUT /memory-settings",
      "DELETE /memories?version=12",
      "PUT /favorites/101",
      "DELETE /favorites/101",
    ]);
    expect(requests[0]?.body).toEqual({ version: 9, value: "清淡" });
    expect(requests[2]?.body).toEqual({ version: 11, learningEnabled: false });
    expect(
      requests.filter((x) => x.path === "/signals").map((x) => x.body),
    ).toEqual([{ eventId: "v2", targetType: "PRODUCT", targetId: "10" }]);
  });
  it("游客、旧服务或退出详情时不发送行为记录", async () => {
    token = "";
    await observeDetail("SHOP", "1", "v1", () => true);
    token = "alice";
    await observeDetail("SHOP", "2", "v2", () => false);
    responses.push({ statusCode: 404, data: { code: "NOT_FOUND" } });
    await observeDetail("SHOP", "3", "v3", () => true);
    expect(requests.map((r) => r.path)).toEqual(["/memories"]);
  });
});
it("识别与播报能力独立，最终转写只提交一次", () => {
  expect(
    audioFeatures({
      ...opened,
      audio: true,
      ticket: "x",
      asr: true,
      tts: false,
    }),
  ).toEqual({ asr: true, tts: false });
  let receive!: (e: { data: string }) => void;
  let end!: () => void;
  const send = vi.fn(),
    final = vi.fn();
  vi.stubGlobal("wx", {
    ...wx,
    connectSocket: () => ({
      onMessage: (fn: typeof receive) => {
        receive = fn;
      },
      send,
      close: vi.fn(),
      onError: vi.fn(),
      onClose: vi.fn(),
    }),
    getRecorderManager: () => ({
      onStop: (fn: typeof end) => {
        end = fn;
      },
      onError: vi.fn(),
      onFrameRecorded: vi.fn(),
      start: vi.fn(),
      stop: () => end(),
    }),
  });
  const channel = new AudioChannel("once", {
    ready: vi.fn(),
    partial: vi.fn(),
    final,
    error: vi.fn(),
  });
  channel.start();
  channel.end();
  const id = JSON.parse(send.mock.calls[0]![0].data).turnId;
  const event = {
    data: JSON.stringify({ type: "asr.final", text: "第一家", turnId: id }),
  };
  receive(event);
  receive(event);
  channel.speak(id);
  receive(event);
  expect(final).toHaveBeenCalledTimes(1);
  channel.close();
});
