import { afterEach, expect, it, vi } from "vitest";

interface LoginPage {
  data: Record<string, unknown>;
  setData(patch: Record<string, unknown>): void;
  submit(): Promise<void>;
  getCode(): Promise<void>;
}

afterEach(() => vi.unstubAllGlobals());

it("登录或验证码请求失败时结束加载，允许重试且不重复弹窗", async () => {
  const register = vi.fn<(page: LoginPage) => void>();
  vi.stubGlobal("Page", register);
  vi.stubGlobal("wx", {
    request: vi.fn((options) =>
      options.success({
        statusCode: 401,
        data: { code: "AUTHENTICATION_FAILED", message: "手机号或密码错误" },
      }),
    ),
    showToast: vi.fn(),
  });
  await import("../miniprogram/package-user/pages/login/index");
  const page = register.mock.calls[0]![0];
  page.setData = (patch) => Object.assign(page.data, patch);
  page.setData({
    mode: "PASSWORD",
    phone: "13800139000",
    password: "test1234",
  });
  await expect(page.submit()).resolves.toBeUndefined();
  expect(page.data.loading).toBe(false);
  expect(wx.showToast).toHaveBeenCalledTimes(1);
  expect(wx.showToast).toHaveBeenCalledWith({
    title: "手机号或密码错误",
    icon: "none",
  });

  page.setData({ mode: "SMS" });
  vi.stubGlobal("wx", {
    ...wx,
    request: vi.fn((options) =>
      options.fail({ errMsg: "request:fail timeout" }),
    ),
  });
  await expect(page.getCode()).resolves.toBeUndefined();
  expect(page.data.codeLoading).toBe(false);
  expect(page.data.countdown).toBe(0);
  expect(wx.showToast).toHaveBeenCalledTimes(2);
});
