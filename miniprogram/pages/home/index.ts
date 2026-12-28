import { audience, collectReminders } from "../../services/reminders";
import {
  ensureDiscoveryContext,
  ensureRealLocation,
  loadAvailableCities,
  locationFailureMessage,
  openLocationSettings,
  syncCityPreference,
} from "../../services/city";
import {
  loadFeedPage,
  loadHomeSections,
  setAuthorFollowing,
  setPostLiked,
} from "../../services/feed";
import { authStore } from "../../store/auth";
import { cityStore } from "../../store/city";
import { feedStore, type HomeFeedMode } from "../../store/feed";
import type { PostCard, SectionSummary } from "../../types";
import {
  navigateToLogin,
  requireLogin,
  syncTabBar,
} from "../../utils/navigation";
import {
  postDetailUrl,
  sectionDetailUrl,
  shopDetailUrl,
  userProfileUrl,
} from "../../utils/routes";
import { createRequestScope } from "../../utils/scope";
import { loadPicks, type presentPicks } from "../../services/home-picks";
import { session } from "../../utils/session";
import { voiceEntryEnabled } from "../../config/env";

const PAGE_SIZE = 10;

Page({
  data: {
    reminder: "",
    assistantEnabled: voiceEntryEnabled(),
    assistantVisible: false,
    mode: "RECOMMENDED" as HomeFeedMode,
    sections: [] as SectionSummary[],
    feedCount: 0,
    columns: [] as Array<{ key: string; items: PostCard[] }>,
    picks: [] as ReturnType<typeof presentPicks>,
    picking: false,
    personal: false,
    pickHeading: "同城精选",
    feedLoading: false,
    feedRefreshing: false,
    feedHasMore: true,
    feedError: "",
    sectionLoading: true,
    sectionError: "",
    loggedIn: authStore.isLoggedIn(),
    currentUserId: authStore.user?.id || "",
    likingIds: {} as Record<string, boolean>,
    followingIds: {} as Record<string, boolean>,
    locationLabel: "",
    locationSource: "",
    locationStatus: "LOCATING",
    locationError: "",
    cityReady: false,
    cityPickerVisible: false,
    cityLoading: false,
    cities: [] as Array<{ code: string; name: string }>,
  },
  onLoad() {
    this.scope = createRequestScope();
    this.setData({ mode: feedStore.getMode() });
    this.syncCurrentFeed();
    void this.initializeHome();
  },
  reminderVersion: 0,
  onHide() {
    this.reminderVersion++;
  },
  openReminders() {
    if (authStore.isLoggedIn())
      wx.navigateTo({ url: "/package-user/pages/reminders/index" });
  },
  onAssistantVisibility(
    e: WechatMiniprogram.CustomEvent<{ visible: boolean }>,
  ) {
    this.setData({ assistantVisible: e.detail.visible });
    this.syncOverlay();
  },
  syncOverlay() {
    // 自定义 tabBar 独立于 page-container 的层叠上下文。
    syncTabBar(this, this.data.assistantVisible || this.data.cityPickerVisible);
  },
  onShow() {
    this.syncOverlay();
    const loggedIn = authStore.isLoggedIn();
    const request = ++this.reminderVersion;
    this.setData({ reminder: "" });
    if (loggedIn) {
      const scope = audience();
      void collectReminders(scope)
        .then(({ items }) => {
          if (request === this.reminderVersion && scope.valid() && items[0])
            this.setData({
              reminder:
                items[0].title +
                (items.length > 1 ? " 等 " + items.length + " 条提醒" : ""),
            });
        })
        .catch(() => undefined);
    }
    const locationState = cityStore.getState();
    const selectedCityCode = locationState.selectedCity?.code || "";
    const locationKey = `${locationState.selectionMode}:${selectedCityCode}:${locationState.locationContext?.districtCode || ""}`;
    const cityChanged = Boolean(
      selectedCityCode && locationKey !== this.locationKey,
    );
    if (cityChanged) {
      this.cityCode = selectedCityCode;
      this.locationKey = locationKey;
      this.resetRecommendations();
      const context = locationState.locationContext;
      this.setData({
        locationLabel: formatLocationArea(
          locationState.selectedCity?.name || "",
          locationState.selectionMode === "REAL_LOCATION"
            ? context?.districtName
            : undefined,
        ),
        locationSource: locationSourceLabel(locationState.selectionMode),
        locationStatus:
          locationState.selectionMode === "REAL_LOCATION"
            ? "READY"
            : locationState.locationStatus,
        cityReady: true,
      });
    }
    this.setData({
      loggedIn,
      currentUserId: authStore.user?.id || "",
    });

    if (!this.initialized) return;
    void this.refreshPicks();
    if (this.data.mode === "RECOMMENDED") {
      if (cityChanged || feedStore.shouldLoad("RECOMMENDED")) {
        void this.loadFeed("RECOMMENDED");
      }
    } else if (loggedIn) {
      if (feedStore.shouldLoad("FOLLOWING")) {
        void this.loadFeed("FOLLOWING");
      }
    } else {
      feedStore.setMode("RECOMMENDED");
      this.setData({ mode: "RECOMMENDED" });
      this.syncCurrentFeed();
    }
    this.restoreScrollPosition();
  },
  onUnload() {
    this.reminderVersion++;
    this.pickVersion++;
    this.scope?.close();
  },
  onPageScroll(event: WechatMiniprogram.Page.IPageScrollOption) {
    feedStore.setScrollTop(this.data.mode, event.scrollTop);
  },
  onReachBottom() {
    if (!this.data.cityReady) return;
    const state = feedStore.getState(this.data.mode);
    if (state.hasMore && !state.loading && !state.refreshing) {
      void this.loadFeed(this.data.mode);
    }
  },
  onPullDownRefresh() {
    void this.refreshCurrentFeed();
  },
  async initializeHome() {
    this.setData({ sectionLoading: false });
    this.retrySections();
    const [cityResult] = await Promise.allSettled([
      this.scope?.run(ensureDiscoveryContext()),
    ]);

    this.initialized = true;
    if (cityResult.status === "fulfilled" && cityResult.value) {
      this.cityCode = cityResult.value.code;
      void this.refreshPicks();
      this.locationKey = this.locationKeyFor(cityResult.value);
      this.setData({
        locationLabel: formatLocationArea(
          cityResult.value.name,
          cityResult.value.selectionMode === "REAL_LOCATION"
            ? cityResult.value.districtName
            : "",
        ),
        locationSource: locationSourceLabel(cityResult.value.selectionMode),
        locationStatus: cityStore.getState().locationStatus,
        cityReady: true,
      });
      if (feedStore.shouldLoad("RECOMMENDED")) {
        await this.loadFeed("RECOMMENDED");
      }
    } else {
      const locationError =
        cityResult.status === "rejected" ? cityResult.reason : undefined;
      const locationStatus = cityStore.getState().locationStatus;
      this.cityCode = "";
      this.setData({
        locationStatus: locationStatus === "DENIED" ? "DENIED" : "FAILED",
        locationError: locationFailureMessage(locationError),
      });
    }

    if (
      this.data.mode === "FOLLOWING" &&
      authStore.isLoggedIn() &&
      feedStore.shouldLoad("FOLLOWING")
    ) {
      await this.loadFeed("FOLLOWING");
    }
    this.restoreScrollPosition();
  },
  feedRequests: { RECOMMENDED: 0, FOLLOWING: 0 },
  resetRecommendations() {
    this.feedRequests.RECOMMENDED++;
    feedStore.resetFeed("RECOMMENDED");
  },
  async loadFeed(mode: HomeFeedMode, refresh = false) {
    if (!feedStore.startLoading(mode, refresh)) return;
    const sequence = ++this.feedRequests[mode];
    const currentRequest = () => sequence === this.feedRequests[mode];
    if (mode === this.data.mode) {
      this.setData({ feedError: "" });
      this.syncCurrentFeed();
    }

    try {
      if (mode === "RECOMMENDED" && !this.cityCode) {
        const city = await this.scope?.run(ensureDiscoveryContext());
        if (!city || !currentRequest()) return;
        this.cityCode = city.code;
      }

      const current = feedStore.getState(mode);
      const location = cityStore.getState();
      const coordinates =
        location.selectionMode === "REAL_LOCATION"
          ? { longitude: location.longitude, latitude: location.latitude }
          : {};
      const page = await this.scope?.run(
        loadFeedPage(mode, {
          cityCode: this.cityCode,
          ...coordinates,
          cursor:
            !refresh && current.items.length > 0
              ? (current.nextCursor ?? undefined)
              : undefined,
          offset:
            !refresh && current.items.length > 0
              ? current.nextOffset
              : undefined,
          size: PAGE_SIZE,
        }),
      );
      if (!page || !currentRequest()) return;
      feedStore.applyPage(mode, page, refresh);
    } catch (error) {
      if (currentRequest() && mode === this.data.mode)
        this.setData({ feedError: this.errorMessage(error) });
    } finally {
      if (currentRequest()) {
        feedStore.finishLoading(mode);
        if (mode === this.data.mode) this.syncCurrentFeed();
      }
    }
  },
  async refreshCurrentFeed() {
    try {
      if (!this.data.cityReady) {
        await this.restoreLocation();
        return;
      }
      void this.refreshPicks();
      await this.loadFeed(this.data.mode, true);
    } finally {
      wx.stopPullDownRefresh();
    }
  },
  switchMode(event: WechatMiniprogram.TouchEvent) {
    const mode = String(event.currentTarget.dataset.mode) as HomeFeedMode;
    if (mode === this.data.mode) return;

    feedStore.setMode(mode);
    this.setData({ mode, feedError: "" });
    this.syncCurrentFeed();
    this.restoreScrollPosition();

    if (mode === "FOLLOWING" && !authStore.isLoggedIn()) {
      navigateToLogin("/pages/home/index");
      return;
    }
    if (feedStore.shouldLoad(mode)) void this.loadFeed(mode);
  },
  async retryFeed() {
    await this.loadFeed(this.data.mode, true);
  },
  async restoreLocation() {
    if (this.data.locationStatus === "LOCATING") return;
    this.setData({ locationStatus: "LOCATING", locationError: "" });
    try {
      if (cityStore.getState().locationStatus === "DENIED") {
        const granted = await openLocationSettings();
        if (!granted)
          throw new Error("定位失败，请在微信设置中允许访问位置后重试");
      }
      const context = await this.scope?.run(ensureRealLocation(true));
      if (!context) throw new Error("定位解析失败");
      this.cityCode = context.code;
      void this.refreshPicks();
      this.locationKey = this.locationKeyFor(context);
      this.resetRecommendations();
      this.setData({
        locationLabel: formatLocationArea(context.name, context.districtName),
        locationSource: "当前定位",
        locationStatus: "READY",
        cityReady: true,
      });
      await this.loadFeed(this.data.mode, true);
    } catch (error) {
      const message = locationFailureMessage(error);
      this.setData({
        locationStatus:
          cityStore.getState().locationStatus === "DENIED"
            ? "DENIED"
            : "FAILED",
        locationError: message,
      });
      if (this.data.cityReady) wx.showToast({ icon: "none", title: message });
    }
  },
  async openCityPicker() {
    if (this.data.cityLoading || this.data.assistantVisible) return;
    this.setData({ cityLoading: true });
    try {
      const cities = await this.scope?.run(loadAvailableCities());
      if (cities) {
        const location = cityStore.getState();
        this.setData({
          cities: cities
            .map((city) => ({
              ...city,
              isCurrentLocation:
                location.selectionMode === "REAL_LOCATION" &&
                location.selectedCity?.code === city.code,
            }))
            .sort(
              (a, b) =>
                Number(b.isCurrentLocation) - Number(a.isCurrentLocation),
            ),
          cityPickerVisible: true,
        });
        this.syncOverlay();
      }
    } catch (error) {
      wx.showToast({
        title: error instanceof Error ? error.message : "城市列表加载失败",
        icon: "none",
      });
    } finally {
      this.setData({ cityLoading: false });
    }
  },
  closeCityPicker() {
    this.setData({ cityPickerVisible: false });
    this.syncOverlay();
  },
  noop() {},
  selectCity(event: WechatMiniprogram.TouchEvent) {
    const code = String(event.currentTarget.dataset.code || "");
    const city = this.data.cities.find((item) => item.code === code);
    if (!city) return;
    const currentLocation = cityStore.getState();
    // 再次选择当前真实定位城市时保持 REAL_LOCATION，不能意外清除区县和坐标。
    if (
      currentLocation.selectionMode === "REAL_LOCATION" &&
      currentLocation.selectedCity?.code === city.code
    ) {
      this.closeCityPicker();
      return;
    }
    cityStore.select(city);
    syncCityPreference(city.code);
    this.cityCode = city.code;
    void this.refreshPicks();
    this.locationKey = `MANUAL_CITY:${city.code}:`;
    this.resetRecommendations();
    this.closeCityPicker();
    this.setData({
      locationLabel: city.name,
      locationSource: "已选择",
      locationStatus: "IDLE",
      cityReady: true,
      feedError: "",
    });
    void this.loadFeed("RECOMMENDED", true);
  },
  retrySections() {
    if (this.data.sectionLoading) return;
    this.setData({ sectionLoading: true, sectionError: "" });
    void this.scope
      ?.run(loadHomeSections())
      .then((sections) => {
        if (sections) this.setData({ sections, sectionLoading: false });
      })
      .catch(() => {
        this.setData({
          sectionLoading: false,
          sectionError: "分区暂时加载失败",
        });
      });
  },
  openPost(event: WechatMiniprogram.CustomEvent<{ id: string }>) {
    wx.navigateTo({ url: postDetailUrl(event.detail.id) });
  },
  openComment(event: WechatMiniprogram.CustomEvent<{ id: string }>) {
    wx.navigateTo({
      url: postDetailUrl(event.detail.id, { focusComposer: true }),
    });
  },
  openHighlight(
    event: WechatMiniprogram.CustomEvent<{
      postId: string;
      commentId: string;
    }>,
  ) {
    wx.navigateTo({
      url: postDetailUrl(event.detail.postId, {
        focusCommentId: event.detail.commentId,
      }),
    });
  },
  openAuthor(event: WechatMiniprogram.CustomEvent<{ id: string }>) {
    wx.navigateTo({ url: userProfileUrl(event.detail.id) });
  },
  openSection(event: WechatMiniprogram.CustomEvent<{ id: string }>) {
    wx.navigateTo({ url: sectionDetailUrl(event.detail.id) });
  },
  async toggleLike(
    event: WechatMiniprogram.CustomEvent<{ id: string; liked: boolean }>,
  ) {
    if (!requireLogin("/pages/home/index")) return;
    const { id, liked } = event.detail;
    if (this.data.likingIds[id]) return;

    const rollback = feedStore.optimisticallySetLiked(id, liked);
    this.setOperationState("likingIds", id, true);
    this.syncCurrentFeed();
    try {
      await setPostLiked(id, liked);
    } catch {
      rollback();
      this.syncCurrentFeed();
    } finally {
      this.setOperationState("likingIds", id, false);
    }
  },
  async toggleFollow(
    event: WechatMiniprogram.CustomEvent<{
      authorId: string;
      followed: boolean;
    }>,
  ) {
    if (!requireLogin("/pages/home/index")) return;
    const { authorId, followed } = event.detail;
    if (this.data.followingIds[authorId]) return;

    const rollback = feedStore.optimisticallySetFollowing(authorId, followed);
    this.setOperationState("followingIds", authorId, true);
    this.syncCurrentFeed();
    try {
      await setAuthorFollowing(authorId, followed);
    } catch {
      rollback();
      this.syncCurrentFeed();
    } finally {
      this.setOperationState("followingIds", authorId, false);
    }
  },
  loginForFollowing() {
    navigateToLogin("/pages/home/index");
  },
  pickVersion: 0,
  pickCity: "",
  pickOwner: "",
  async refreshPicks() {
    const version = ++this.pickVersion;
    const city = this.cityCode;
    if (!city) return;
    const token = session.getToken();
    const changed = this.pickCity !== city || this.pickOwner !== token;
    this.pickCity = city;
    this.pickOwner = token;
    this.setData({
      picking: true,
      ...(changed
        ? { picks: [], personal: false, pickHeading: "同城精选" }
        : {}),
    });
    try {
      const result = await loadPicks(city);
      if (
        version !== this.pickVersion ||
        this.cityCode !== city ||
        token !== session.getToken()
      )
        return;
      this.setData({
        picks: result.items,
        personal: result.personalized,
        pickHeading: result.personalized ? "为你精选" : "同城精选",
      });
    } catch {
      if (version === this.pickVersion)
        this.setData({ picks: [], personal: false, pickHeading: "同城精选" });
    } finally {
      if (version === this.pickVersion) this.setData({ picking: false });
    }
  },
  askPick(event: WechatMiniprogram.TouchEvent) {
    if (this.data.cityPickerVisible || !this.data.assistantEnabled) return;
    const pick = this.data.picks.find(
      (item) => String(item.shopId) === String(event.currentTarget.dataset.id),
    );
    if (pick)
      this.selectComponent("#home-assistant")?.openSheet(
        "SHOP",
        String(pick.shopId),
        pick.name,
      );
  },
  openPick(event: WechatMiniprogram.TouchEvent) {
    const id = event.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: shopDetailUrl(String(id)) });
  },
  syncCurrentFeed() {
    const state = feedStore.getState(this.data.mode);
    const columns = [
      { key: "left", items: [] as PostCard[] },
      { key: "right", items: [] as PostCard[] },
    ] as const;
    const heights: [number, number] = [0, 0];
    state.items.forEach((post) => {
      const side = heights[0] <= heights[1] ? 0 : 1;
      columns[side].items.push(post);
      const first = post.media[0];
      const ratio =
        first?.height && first?.width ? first.height / first.width : 1;
      heights[side] +=
        184 + (first ? 340 * Math.max(0.78, Math.min(1.34, ratio)) : 142);
    });
    this.setData({
      feedCount: state.items.length,
      columns: [...columns],
      feedLoading: state.loading,
      feedRefreshing: state.refreshing,
      feedHasMore: state.hasMore,
    });
  },
  restoreScrollPosition() {
    const { scrollTop } = feedStore.getState(this.data.mode);
    setTimeout(() => wx.pageScrollTo({ scrollTop, duration: 0 }), 0);
  },
  setOperationState(
    field: "likingIds" | "followingIds",
    id: string,
    active: boolean,
  ) {
    this.setData({
      [field]: { ...this.data[field], [id]: active },
    });
  },
  errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : "内容暂时加载失败";
  },
  scope: undefined as ReturnType<typeof createRequestScope> | undefined,
  cityCode: "",
  locationKey: "",
  initialized: false,
  locationKeyFor(context: {
    code: string;
    selectionMode?: string;
    districtCode?: string;
  }) {
    return `${context.selectionMode || "DEFAULT_CITY"}:${context.code}:${context.districtCode || ""}`;
  },
});

function formatLocationArea(cityName: string, districtName?: string): string {
  return districtName ? `${cityName} · ${districtName}` : cityName;
}

function locationSourceLabel(mode?: string): string {
  return mode === "REAL_LOCATION"
    ? "当前定位"
    : mode === "MANUAL_CITY"
      ? "已选择"
      : "默认城市";
}
