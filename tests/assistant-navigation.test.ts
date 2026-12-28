import { afterEach, beforeEach, describe, it, vi, expect } from "vitest";
import { readFileSync } from "node:fs";

let token = "user";
let requests: string[];
let page: any, component: any;
function instance(config: any) {
  return {
    ...config,
    ...config.methods,
    data: { ...config.data },
    setData(patch: any, cb?: () => void) {
      Object.assign(this.data, patch);
      cb?.();
    },
    triggerEvent: vi.fn(),
  };
}
beforeEach(() => {
  vi.resetModules();
  token = "user";
  requests = [];
  vi.stubGlobal("Page", (p: any) => {
    page = instance(p);
  });
  vi.stubGlobal("Component", (p: any) => {
    component = instance(p);
  });
  vi.stubGlobal("getCurrentPages", () => [
    { route: "pages/me/index" },
    { route: "package-ai/pages/history/index" },
  ]);
  vi.stubGlobal("wx", {
    navigateBack: vi.fn(),
    redirectTo: vi.fn(),
    navigateTo: vi.fn(),
    nextTick: (cb: () => void) => cb(),
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    getStorageSync: () => token,
    setStorageSync: vi.fn(),
    request(o: any) {
      const key = o.url.split("/v1/voice")[1];
      requests.push(key);
      const conversation = {
        cityCode: "610100",
        conversationId: "chosen",
        title: "西安午餐",
        revision: 3,
      };
      const data =
        key === "/conversations"
          ? { items: [conversation] }
          : key === "/conversations/chosen/messages"
            ? {
                conversation,
                items: [
                  {
                    messageId: "1",
                    text: "西安两个人吃什么？",
                    role: "USER",
                    turnId: "old",
                    cards: [],
                  },
                ],
              }
            : {
                sessionId: "new",
                contextVersion: 0,
                capabilities: ["historyV1", "turnEventsV1"],
                audio: false,
              };
      o.success({ statusCode: 200, data: { code: "OK", data } });
    },
  });
});
afterEach(() => vi.unstubAllGlobals());
describe("跨页面助手的真实宿主", () => {
  it.each(["me", "panel"])(
    "从 %s 查看历史，选择后只打开指定会话，不创建另一段对话",
    async (from) => {
      await import("../miniprogram/package-ai/pages/history/index");
      const { getAssistant } = await import("../miniprogram/store/assistant");
      page.onLoad({ from });
      await vi.waitFor(() => expect(page.data.items).toHaveLength(1));
      await page.tap({
        currentTarget: { dataset: { id: "chosen", op: "open" } },
      });
      if (from === "panel") expect(wx.navigateBack).toHaveBeenCalledOnce();
      else
        expect(wx.redirectTo).toHaveBeenCalledWith({
          url: "/package-ai/pages/chat/index",
        });
      const bot = getAssistant();
      bot.attach(vi.fn(), { id: "", type: "", title: "" }, vi.fn());
      await vi.waitFor(() => expect(bot.data.ready).toBe(true));
      expect(bot.data.messages[0]?.text).toBe("西安两个人吃什么？");
      expect(requests).toEqual([
        "/conversations",
        "/conversations/chosen/messages",
        "/sessions",
      ]);
    },
  );
  it("门店入口登录后返回同页，唤起面板而不推入全屏页", async () => {
    token = "";
    await import("../miniprogram/components/voice-entry/index");
    const { navigateAfterLogin } =
      await import("../miniprogram/utils/navigation");
    Object.assign(component.data, {
      type: "SHOP",
      target: "11",
      compact: true,
    });
    component.open();
    expect(wx.navigateTo).toHaveBeenCalledWith(
      expect.objectContaining({
        url: expect.stringContaining("assistant%3Areturn"),
      }),
    );
    token = "signed-in";
    navigateAfterLogin("assistant:return");
    component.pageLifetimes.show.call(component);
    expect(component.data.showSheet).toBe(true);
    expect(wx.navigateBack).toHaveBeenCalledOnce();
    expect(wx.navigateTo).toHaveBeenCalledOnce();
    component.refresh();
    expect(component.triggerEvent).toHaveBeenCalledWith("refresh");
  });
  it("券包展示二维码时不再叠加助手半屏", async () => {
    await import("../miniprogram/components/voice-entry/index");
    Object.assign(component.data, {
      type: "VOUCHER",
      target: "",
      disabled: true,
    });
    component.open();
    expect(component.data.opened).toBe(false);
    expect(wx.navigateTo).not.toHaveBeenCalled();
  });
  it("共用组件与会话服务不从 AI 分包同步导入", () => {
    for (const path of [
      "components/assistant-panel/index",
      "components/assistant-message/index",
      "components/assistant-composer/index",
      "components/voice-entry/index",
      "services/assistant-audio",
      "services/assistant",
      "store/assistant",
    ]) {
      const source = readFileSync("miniprogram/" + path + ".ts", "utf8");
      expect(source).not.toMatch(/(?:from|require\()\s*['"][^'"]*package-ai\//);
    }
    const manifest = JSON.parse(readFileSync("miniprogram/app.json", "utf8"));
    expect(
      manifest.subpackages.find((p: any) => p.root === "package-ai").pages,
    ).toEqual(
      expect.arrayContaining([
        "pages/chat/index",
        "pages/history/index",
        "pages/memory/index",
      ]),
    );
  });
});

it("只拖把手改变面板高度，键盘抬起与翻看旧消息不会重发提问或强制滚底", async () => {
  let windowHeight = 800;
  const keyboard = { callback: (_: { height: number }) => {} };
  vi.stubGlobal("wx", {
    ...wx,
    getWindowInfo: () => ({ windowHeight, windowWidth: 375 }),
    onKeyboardHeightChange: (fn: any) => {
      keyboard.callback = fn;
    },
  });
  const { cityStore } = await import("../miniprogram/store/city");
  cityStore.select({ code: "610100", name: "西安" });
  await import("../miniprogram/components/assistant-panel/index");
  const el = component;
  el.createSelectorQuery = () => ({
    select: () => ({
      boundingClientRect: (cb: any) => ({ exec: () => cb({ height: 280 }) }),
    }),
  });
  Object.assign(el.data, {
    sheet: true,
    source: "SHOP",
    reference: "8",
    contextTitle: "测试门店",
  });
  el.lifetimes.attached.call(el);
  await vi.waitFor(() => expect(el.data.ready).toBe(true));
  const touch = (clientY: number) => ({
    touches: [{ clientY }],
    changedTouches: [{ clientY }],
  });
  el.startDrag(touch(360));
  el.track(touch(250));
  expect(el.data.dragHeight).toBe(550);
  el.drag(touch(250));
  expect(el.data.full).toBe(true);
  el.tapGrip();
  expect(el.data.full).toBe(true);
  el.startDrag(touch(42));
  el.track(touch(500));
  expect(el.data.dragHeight).toBeGreaterThan(0);
  keyboard.callback({ height: 270 });
  expect(el.data.keyboard).toBe(270);
  expect(el.data.dragHeight).toBe(0);
  expect(el.data.covered).toBe(270);
  windowHeight = 530;
  el.pageLifetimes.resize.call(el);
  expect(el.data.covered).toBe(0);
  expect(el.data.height).toBe(530);
  windowHeight = 800;
  el.startDrag(touch(80));
  el.drag(touch(340));
  expect(el.data.full).toBe(true);
  keyboard.callback({ height: 0 });
  el.expand();
  expect(el.data.full).toBe(false);
  el.scrolling({ detail: { scrollTop: 300, scrollHeight: 800 } });
  el.scrolling({ detail: { scrollTop: 100, scrollHeight: 800 } });
  const { getAssistant } = await import("../miniprogram/store/assistant");
  getAssistant().append({ id: "a", text: "最新一条" });
  expect(el.data.unread).toBe(true);
  el.bottom();
  expect(el.data.unread).toBe(false);
  expect(requests).toEqual(["/sessions"]);
  el.lifetimes.detached.call(el);
});

it("返回留在页面栈内的旧半屏时不携带上一账号的订单编号", async () => {
  const { cityStore } = await import("../miniprogram/store/city");
  cityStore.select({ code: "610100", name: "西安" });
  await import("../miniprogram/components/assistant-panel/index");
  const el = component;
  el.createSelectorQuery = () => ({
    select: () => ({
      boundingClientRect: (cb: any) => ({ exec: () => cb({ height: 280 }) }),
    }),
  });
  Object.assign(el.data, {
    sheet: true,
    source: "ORDER",
    reference: "122",
    contextTitle: "订单",
  });
  el.lifetimes.attached.call(el);
  await vi.waitFor(() => expect(el.data.ready).toBe(true));
  el.pageLifetimes.hide.call(el);
  token = "another";
  el.pageLifetimes.show.call(el);
  expect(el.triggerEvent).toHaveBeenCalledWith("close");
  expect(el.data.ready).toBe(false);
  expect(el.data.messages).toEqual([]);
  expect(requests).toEqual(["/sessions"]);
});

it("首页登录返回保留首选门店，关闭动画完成才恢复底栏", async () => {
  token = "";
  await import("../miniprogram/components/voice-entry/index");
  Object.assign(component.data, { type: "", target: "", disabled: false });
  component.openSheet("SHOP", "11", "原来选的店");
  component.openSheet("SHOP", "23", "换批后的店");
  expect(component.data.opened).toBe(false);
  token = "user";
  component.pageLifetimes.show.call(component);
  expect(component.data).toMatchObject({
    openedTarget: "11",
    openedTitle: "原来选的店",
    showSheet: true,
  });
  expect(component.triggerEvent).toHaveBeenCalledWith("visibility", {
    visible: true,
  });
  component.close();
  expect(component.triggerEvent).not.toHaveBeenCalledWith("visibility", {
    visible: false,
  });
  component.removed();
  expect(component.triggerEvent).toHaveBeenCalledWith("visibility", {
    visible: false,
  });
  expect(component.data.opened).toBe(false);
});

it("首页和城市选择器共用底栏显隐逻辑，切回普通页面恢复", async () => {
  const { syncTabBar } = await import("../miniprogram/utils/navigation");
  const setData = vi.fn();
  const host = { route: "pages/home/index", getTabBar: () => ({ setData }) };
  syncTabBar(host as any, true);
  syncTabBar(host as any);
  expect(setData.mock.calls).toEqual([
    [{ value: "/pages/home/index", overlayVisible: true }],
    [{ value: "/pages/home/index", overlayVisible: false }],
  ]);
  const home = readFileSync("miniprogram/pages/home/index.wxml", "utf8");
  expect(home.match(/<voice-entry/g)).toHaveLength(1);
  expect(home).toContain('bind:visibility="onAssistantVisibility"');
  expect(
    readFileSync("miniprogram/custom-tab-bar/index.wxml", "utf8"),
  ).toContain('wx:if="{{!overlayVisible}}"');
});

it("拖动接近刘海时立即预留顶部和胶囊，窄屏半屏仍可用", async () => {
  const { panelGeometry } =
    await import("../miniprogram/components/assistant-panel/geometry");
  const rest = panelGeometry(667, 375, 46, 104, 78, 0, false);
  expect(rest.height).toBe(367);
  expect(rest.inset).toBe(0);
  expect(rest.capsule).toBe(12);
  const drag = panelGeometry(667, 375, 46, 104, 78, 0, false, 654);
  expect(drag.inset).toBe(33);
  expect(drag.capsule).toBe(104);
  const small = panelGeometry(568, 320, 32, 100, 64, 0, false);
  expect(small.height).toBeGreaterThanOrEqual(310);
  expect(panelGeometry(568, 320, 32, 100, 64, 300, true).compact).toBe(true);
});
