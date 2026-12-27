import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { loadPicks, presentPicks } from "../miniprogram/services/home-picks";
import { PostDraftStore } from "../miniprogram/store/post-draft";
const stubs = vi.hoisted(() => ({
  auth: vi.fn(),
  api: vi.fn(),
  shops: vi.fn(),
}));
vi.mock("../miniprogram/utils/session", () => ({
  session: { getToken: stubs.auth },
}));
vi.mock("../miniprogram/utils/request", () => ({ request: stubs.api }));
vi.mock("../miniprogram/config/env", () => ({ voiceEntryEnabled: () => true }));
vi.mock("../miniprogram/services/shop", () => ({ loadShopPage: stubs.shops }));
const shop = {
  shopId: "1",
  name: "同盛祥",
  avgPriceCents: 4800,
  score: 4.4,
  reason: "人均符合常用预算",
};
describe("首页精选和双列社区", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubs.shops.mockResolvedValue({
      items: [{ id: "2", name: "贾三", avgPrice: 32 }],
    });
  });
  it("去重且不混淆人均和套餐金额", () => {
    const picks = presentPicks([
      { ...shop, voucherPriceCents: 7900 },
      shop,
      { ...shop, shopId: "3" },
      { ...shop, shopId: "4" },
    ]);
    expect(picks.map((p) => p.shopId)).toEqual(["1", "3"]);
    expect(picks[0]).toMatchObject({ price: "人均 ¥48", rating: "4.4" });
  });
  it("游客不发起助手请求", async () => {
    stubs.auth.mockReturnValue("");
    expect((await loadPicks("610100")).items[0]?.price).toBe("人均 ¥32");
    expect(stubs.api).not.toHaveBeenCalled();
  });
  it("按城市接收推荐，失败仅回退公开列表", async () => {
    stubs.auth.mockReturnValue("token");
    stubs.api
      .mockResolvedValueOnce({
        data: { cityCode: "610100", mode: "PERSONALIZED", items: [shop] },
      })
      .mockRejectedValueOnce(new Error("offline"));
    expect((await loadPicks("610100")).personalized).toBe(true);
    expect((await loadPicks("610100")).personalized).toBe(false);
    expect(stubs.shops).toHaveBeenCalledTimes(1);
  });
  it("精选在社区上方，分栏保留内容入口", () => {
    const tpl = readFileSync("miniprogram/pages/home/index.wxml", "utf8");
    expect(tpl.indexOf('class="picks"')).toBeLessThan(
      tpl.indexOf('class="home-tabs"'),
    );
    expect(tpl).toContain('wx:for="{{columns}}"');
    expect(tpl).toContain('bind:openpost="openPost"');
  });
  it("草稿不跨用户或环境", () => {
    const map = new Map();
    vi.stubGlobal("wx", {
      getStorageSync: (k: string) => map.get(k),
      setStorageSync: (k: string, v: string) => map.set(k, v),
    });
    new PostDraftStore("cloud/a").updateText("title", "我的分享");
    expect(new PostDraftStore("cloud/b").restore().title).toBe("");
    expect(new PostDraftStore("mono/a").restore().title).toBe("");
    expect(new PostDraftStore("cloud/a").restore().title).toBe("我的分享");
    vi.unstubAllGlobals();
  });
});
