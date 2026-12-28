import { setAssistantForeground } from "./store/assistant-lifecycle";
import { startupDetection } from "./config/env";
import { authStore } from "./store/auth";
import { flushMediaCleanupQueue } from "./services/media";

App({
  globalData: { motionEnabled: true },
  onLaunch() {
    startupDetection();
    authStore.restore();
    const performance = wx.getDeviceInfo().benchmarkLevel;
    this.globalData.motionEnabled =
      performance === undefined || performance < 0 || performance >= 10;
  },
  onHide() {
    setAssistantForeground(false);
  },
  onShow() {
    setAssistantForeground(true);
    if (authStore.isLoggedIn()) void flushMediaCleanupQueue();
  },
});
