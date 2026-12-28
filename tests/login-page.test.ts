import { afterEach, expect, it, vi } from "vitest";

interface LoginPage {
  data: Record<string, unknown>;
  setData(patch: Record<string, unknown>): void;
  submit(): Promise<void>;
}

afterEach(() => vi.unstubAllGlobals());

it("微信登录请求失败时结束加载，允许重试且不重复弹窗", async () => {
  const register = vi.fn<(page: LoginPage) => void>();
  vi.stubGlobal("Page", register);
  vi.stubGlobal("wx", {
    login: vi.fn((options) => options.fail()),
    showToast: vi.fn(),
  });
  await import("../miniprogram/package-user/pages/login/index");
  const page = register.mock.calls[0]![0];
  page.setData = (patch) => Object.assign(page.data, patch);
  await expect(page.submit()).resolves.toBeUndefined();
  expect(page.data.loading).toBe(false);
  expect(page.data.error).toContain("微信登录未完成");
  await page.submit();
  expect(wx.login).toHaveBeenCalledTimes(2);
  expect(wx.showToast).not.toHaveBeenCalled();
});
