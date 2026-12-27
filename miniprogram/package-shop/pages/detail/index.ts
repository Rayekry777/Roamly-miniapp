import { photoCredit } from "../../../utils/curated-photos";
import { loadShopDetail, loadShopPostPage } from "../../../services/shop";
import { listVoucherProducts } from "../../../services/voucher-product";
import { cityStore } from "../../../store/city";
import type { PostCard, Shop, VoucherProductListItem } from "../../../types";
import {
  postDetailUrl,
  shopReviewsUrl,
  userProfileUrl,
  voucherProductUrl,
} from "../../../utils/routes";
import { createRequestScope } from "../../../utils/scope";
import {
  eventId,
  favoriteShop,
  observeDetail,
} from "../../../services/assistant-profile";
import { session } from "../../../utils/session";

type ModuleStatus = "IDLE" | "LOADING" | "READY" | "ERROR";

Page({
  data: {
    canFavorite: false,
    favorite: false,
    savingFavorite: false,
    credit: "",
    creditLabel: "",
    shop: null as Shop | null,
    scoreText: "0.0",
    loading: true,
    error: "",
    vouchers: [] as VoucherProductListItem[],
    voucherStatus: "IDLE" as ModuleStatus,
    voucherError: "",
    posts: [] as PostCard[],
    postStatus: "IDLE" as ModuleStatus,
    postError: "",
  },
  showPhotoCredit() {
    wx.showModal({
      title: "图片来源与授权",
      content: this.data.credit,
      showCancel: false,
    });
  },
  onLoad(options) {
    this.shopId = String(options.id || "");
    this.scope = createRequestScope();
    if (!this.shopId) {
      this.setData({ loading: false, error: "缺少商户 ID" });
      return;
    }
    void this.loadShop();
  },
  onShow() {
    if (this.viewer !== session.getToken()) {
      this.viewer = session.getToken();
      this.viewId = "";
      this.setData({
        canFavorite: false,
        favorite: false,
        savingFavorite: false,
      });
    }
    this.visible = true;
    if (this.loaded && this.shopId) {
      void this.loadShop();
      if (this.data.voucherStatus !== "IDLE") void this.loadVouchers();
    }
  },
  onHide() {
    this.visible = false;
  },
  onUnload() {
    this.visible = false;
    this.scope?.close();
    this.observers.forEach((observer) => observer.disconnect());
    this.observers = [];
  },
  async loadShop() {
    this.setData({ loading: true, error: "" });
    const location = cityStore.getState();
    try {
      const shop = await this.scope?.run(
        loadShopDetail(this.shopId, {
          longitude: location.longitude,
          latitude: location.latitude,
        }),
      );
      if (!shop) return;
      this.setData({
        shop,
        credit: photoCredit(shop.cover),
        creditLabel: photoCredit(shop.cover).split(" · ")[0],
        scoreText: shop.score.toFixed(1),
        loading: false,
      });
      this.loaded = true;
      if (!this.viewId && this.visible && this.viewer) {
        this.viewId = eventId();
        void this.loadFavorite(this.viewId);
      }
      this.observers.forEach((observer) => observer.disconnect());
      this.observers = [];
      wx.nextTick(() => this.observeLazyModules());
    } catch (error) {
      this.setData({
        shop: null,
        loading: false,
        error: error instanceof Error ? error.message : "商户暂时加载失败",
      });
    }
  },
  async loadFavorite(id: string) {
    const active = () =>
      this.visible && this.viewId === id && this.viewer === session.getToken();
    const favorite = await observeDetail("SHOP", this.shopId, id, active);
    if (!active() || favorite === undefined) {
      if (this.viewId === id) this.viewId = "";
      return;
    }
    this.setData({ canFavorite: true, favorite });
  },
  async toggleFavorite() {
    if (
      !this.data.canFavorite ||
      this.data.savingFavorite ||
      this.viewer !== session.getToken()
    )
      return;
    this.setData({ savingFavorite: true });
    const viewer = this.viewer;
    try {
      const result = await favoriteShop(this.shopId, !this.data.favorite);
      if (this.viewer !== viewer || session.getToken() !== viewer) return;
      this.setData({ favorite: result.shopIds.includes(this.shopId) });
    } catch (e) {
      if (this.visible && this.viewer === viewer)
        wx.showToast({
          title: e instanceof Error ? e.message : "请稍后重试",
          icon: "none",
        });
    } finally {
      if (this.viewer === viewer) this.setData({ savingFavorite: false });
    }
  },
  observeLazyModules() {
    if (this.observers.length || !this.data.shop) return;
    this.observeOnce("#voucher-section", () => void this.loadVouchers());
    this.observeOnce("#post-section", () => void this.loadPosts());
  },
  observeOnce(selector: string, action: () => void) {
    const observer = this.createIntersectionObserver({});
    this.observers.push(observer);
    observer.relativeToViewport({ bottom: 120 }).observe(selector, (result) => {
      if (result.intersectionRatio <= 0) return;
      observer.disconnect();
      action();
    });
  },
  async loadVouchers() {
    if (this.data.voucherStatus === "LOADING") return;
    this.setData({ voucherStatus: "LOADING", voucherError: "" });
    try {
      const products = await this.scope?.run(listVoucherProducts(this.shopId));
      if (!products) return;
      this.setData({
        vouchers: products.map((product) => ({
          product,
          shop: {
            id: this.data.shop?.id || this.shopId,
            name: this.data.shop?.name || "",
            cover: this.data.shop?.cover,
            address: this.data.shop?.address,
          },
          distance: this.data.shop?.distance,
          distanceText: this.data.shop?.distanceText || "",
          itemKey: product.id,
        })),
        voucherStatus: "READY",
      });
    } catch (error) {
      this.setData({
        voucherStatus: "ERROR",
        voucherError:
          error instanceof Error ? error.message : "优惠信息暂时加载失败",
      });
    }
  },
  async loadPosts() {
    if (this.data.postStatus === "LOADING") return;
    this.setData({ postStatus: "LOADING", postError: "" });
    try {
      const result = await this.scope?.run(loadShopPostPage(this.shopId));
      if (!result) return;
      this.setData({ posts: result.items, postStatus: "READY" });
    } catch (error) {
      this.setData({
        postStatus: "ERROR",
        postError:
          error instanceof Error ? error.message : "商户相关动态暂时加载失败",
      });
    }
  },
  openVoucher(event: WechatMiniprogram.CustomEvent<{ id: string }>) {
    const id = String(event.detail.id || "");
    if (!id) return;
    wx.navigateTo({
      url: voucherProductUrl(id),
      fail: () =>
        wx.showToast({ title: "商品详情打开失败，请重试", icon: "none" }),
    });
  },
  openPost(event: WechatMiniprogram.TouchEvent) {
    const postId = String(event.currentTarget.dataset.id || "");
    if (postId) wx.navigateTo({ url: postDetailUrl(postId) });
  },
  openAuthor(event: WechatMiniprogram.TouchEvent) {
    const userId = String(event.currentTarget.dataset.userId || "");
    if (userId) wx.navigateTo({ url: userProfileUrl(userId) });
  },
  openReviews() {
    wx.navigateTo({ url: shopReviewsUrl(this.shopId) });
  },
  navigateShop() {
    const shop = this.data.shop;
    if (!shop || shop.longitude == null || shop.latitude == null) {
      wx.showToast({ title: "暂无门店定位信息", icon: "none" });
      return;
    }
    wx.openLocation({
      latitude: shop.latitude,
      longitude: shop.longitude,
      name: shop.name,
      address: shop.address || "",
      fail: () => wx.showToast({ title: "导航打开失败，请重试", icon: "none" }),
    });
  },
  retryShop() {
    void this.loadShop();
  },
  retryVouchers() {
    void this.loadVouchers();
  },
  retryPosts() {
    void this.loadPosts();
  },
  shopId: "",
  viewer: "",
  visible: false,
  viewId: "",
  scope: undefined as ReturnType<typeof createRequestScope> | undefined,
  observers: [] as WechatMiniprogram.IntersectionObserver[],
  loaded: false,
});
