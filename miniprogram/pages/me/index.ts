import { refreshCurrentUser } from "../../services/auth";
import { authStore } from "../../store/auth";
import {
  navigateToLogin,
  requireLogin,
  syncTabBar,
} from "../../utils/navigation";

import { voiceEntryEnabled } from "../../config/env";

Page({
  data: {
    user: authStore.user,
    showAssistant: voiceEntryEnabled(),
    loading: false,
    loggedIn: authStore.isLoggedIn(),
  },
  onShow() {
    syncTabBar(this);
    const loggedIn = authStore.isLoggedIn();
    this.setData({ loggedIn });
    if (loggedIn) void this.loadUser();
    else this.setData({ user: null, loading: false });
  },
  async loadUser() {
    this.setData({ loading: true });
    try {
      const user = await refreshCurrentUser();
      this.setData({ user });
    } catch {
      this.setData({ loggedIn: authStore.isLoggedIn(), user: authStore.user });
    } finally {
      this.setData({ loading: false });
    }
  },
  openAssistant(event: WechatMiniprogram.TouchEvent) {
    const dest =
      event.currentTarget.dataset.page === "memory" ? "memory" : "history";
    const url = "/package-ai/pages/" + dest + "/index";
    if (requireLogin(url)) wx.navigateTo({ url });
  },
  login() {
    navigateToLogin("/pages/me/index");
  },
  publish() {
    const url = "/package-post/pages/publish/index";
    if (requireLogin(url)) wx.navigateTo({ url });
  },
  myPosts() {
    const url = "/package-post/pages/mine/index";
    if (requireLogin(url)) wx.navigateTo({ url });
  },
  openProfile() {
    const url = "/package-user/pages/account/index";
    if (requireLogin(url)) wx.navigateTo({ url });
  },
  openOrders() {
    const url = "/package-order/pages/list/index";
    if (requireLogin(url)) wx.navigateTo({ url });
  },
  openWallet() {
    const url = "/package-voucher/pages/wallet/index";
    if (requireLogin(url)) wx.navigateTo({ url });
  },
  openReminders() {
    const url = "/package-user/pages/reminders/index";
    if (requireLogin(url)) wx.navigateTo({ url });
  },
  openCustomerService() {
    const url = "/package-user/pages/customer-service/index";
    if (requireLogin(url)) wx.navigateTo({ url });
  },
});
