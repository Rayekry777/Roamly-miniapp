import { listShopTypeTree } from "../../services/shop";
import type { ShopType } from "../../types";
import { syncTabBar } from "../../utils/navigation";
Page({
  data: {
    categories: [] as ShopType[],
    loading: true,
    error: "",
    query: "",
    category: "1",
    sorts: [
      { id: "SCORE", title: "高分优先" },
      { id: "SALES", title: "人气热销" },
      { id: "DISTANCE", title: "离我最近" },
    ],
  },
  changeCategory(e: WechatMiniprogram.TouchEvent) {
    this.setData({ category: String(e.currentTarget.dataset.id) });
  },
  onInput(e: WechatMiniprogram.Input) {
    this.setData({ query: e.detail.value });
  },
  search(e: WechatMiniprogram.BaseEvent) {
    const keyword = encodeURIComponent(this.data.query.trim());
    const sort = e.currentTarget.dataset.sort || "RECOMMENDED";
    wx.navigateTo({
      url:
        "/package-shop/pages/list/index?categoryId=" +
        this.data.category +
        "&keyword=" +
        keyword +
        "&sort=" +
        sort +
        "&fresh=1",
    });
  },
  onLoad() {
    void this.load();
  },
  onShow() {
    syncTabBar(this);
  },
  onPullDownRefresh() {
    void this.load().finally(() => wx.stopPullDownRefresh());
  },
  async load() {
    this.setData({ loading: true, error: "" });
    try {
      const result = await listShopTypeTree();
      this.setData({
        categories: (result.data || []).filter(
          (type) => type.id === "1" || type.id === "2",
        ),
      });
    } catch (error) {
      this.setData({
        error: error instanceof Error ? error.message : "分类加载失败",
      });
    } finally {
      this.setData({ loading: false });
    }
  },
  openCategory(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id);
    if (id !== "1" && id !== "2") return;
    wx.navigateTo({ url: `/package-shop/pages/list/index?categoryId=${id}` });
  },
});
