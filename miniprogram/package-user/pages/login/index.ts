import { loginByWechat } from "../../../services/auth";
import { navigateAfterLogin } from "../../../utils/navigation";
Page({
  data: { loading: false, error: "" },
  redirect: "/pages/home/index",
  alive: true,
  onLoad(options) {
    if (options.redirect) this.redirect = decodeURIComponent(options.redirect);
  },
  onUnload() {
    this.alive = false;
  },
  async submit() {
    if (this.data.loading) return;
    this.setData({ loading: true, error: "" });
    try {
      await loginByWechat();
      if (this.alive) navigateAfterLogin(this.redirect);
    } catch (error) {
      if (this.alive)
        this.setData({
          loading: false,
          error: error instanceof Error ? error.message : "登录失败，请重试",
        });
    }
  },
});
