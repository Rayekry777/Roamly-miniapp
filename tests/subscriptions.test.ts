import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const request = vi.fn();
const ask = vi.fn();
let page: any;
let valid = true;
vi.mock("../miniprogram/utils/request", () => ({ request }));
vi.mock("../miniprogram/config/env", () => ({ activeBackend: () => "cloud" }));
vi.mock("../miniprogram/utils/navigation", () => ({
  requireLogin: () => true,
}));
vi.mock("../miniprogram/services/reminders", () => ({
  topics: ["待支付", "券到期", "订单状态", "退款进度", "客服回复"],
  audience: () => ({ valid: () => valid }),
  collectReminders: async () => ({ items: [] }),
  dismiss: vi.fn(),
}));
const row = {
  topic: "ORDER",
  enabled: true,
  state: "NONE",
  template: "template-order",
};
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  valid = true;
  vi.stubGlobal("Page", (p: any) => {
    page = {
      ...p,
      setData(data: any) {
        Object.assign(p.data, data);
      },
    };
  });
  vi.stubGlobal("wx", { canIUse: () => true, requestSubscribeMessage: ask });
  request.mockResolvedValue({ data: [row] });
  await import("../miniprogram/package-user/pages/reminders/index");
  await page.refresh();
  page.setData({ selected: 2 });
});
afterEach(() => vi.unstubAllGlobals());
describe("微信一次性授权", () => {
  it("加载不自动弹窗，点击只申请选中的主题", async () => {
    expect(ask).not.toHaveBeenCalled();
    page.subscribe();
    page.subscribe();
    expect(ask).toHaveBeenCalledTimes(1);
    const options = ask.mock.calls[0]?.[0];
    expect(options.tmplIds).toEqual([row.template]);
    request.mockResolvedValue({ data: [{ ...row, state: "WAITING" }] });
    options.success({ [row.template]: "accept" });
    await vi.waitFor(() => expect(page.data.channels[2].state).toBe("WAITING"));
    expect(request.mock.calls[1]?.[1].data).toEqual({
      topic: "ORDER",
      template: row.template,
      result: "accept",
    });
  });
  it("拒绝授权不产生待发意愿", async () => {
    page.subscribe();
    ask.mock.calls[0]?.[0].success({ [row.template]: "reject" });
    await vi.waitFor(() => expect(page.data.saving).toBe(false));
    expect(request.mock.calls[1]?.[1].data.result).toBe("reject");
  });
  it("会话变化丢弃旧授权结果，未开放主题不请求权限", () => {
    page.setData({ selected: 0 });
    page.subscribe();
    expect(ask).not.toHaveBeenCalled();
    page.setData({ selected: 2 });
    page.subscribe();
    valid = false;
    ask.mock.calls[0]?.[0].success({ [row.template]: "accept" });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

it("拒绝跨环境提醒，短链接仅在本环境解析", async () => {
  const navigateTo = vi.fn();
  vi.stubGlobal("wx", { navigateTo });
  page.onLoad({ source: "mono", notice: "a".repeat(32) });
  await page.openNotice(page.scope);
  expect(request).toHaveBeenCalledTimes(1);
  expect(navigateTo).not.toHaveBeenCalled();
  page.onLoad({ source: "cloud", notice: "a".repeat(32) });
  request.mockResolvedValueOnce({
    data: "/package-order/pages/detail/index?id=42",
  });
  await page.openNotice(page.scope);
  expect(navigateTo).toHaveBeenCalledTimes(1);
});
it("禁止打开未列入业务白名单的路径", async () => {
  const navigateTo = vi.fn();
  vi.stubGlobal("wx", { navigateTo });
  page.onLoad({ source: "cloud", notice: "b".repeat(32) });
  request.mockResolvedValueOnce({ data: "/pages/other/index" });
  await page.openNotice(page.scope);
  expect(navigateTo).not.toHaveBeenCalled();
});
