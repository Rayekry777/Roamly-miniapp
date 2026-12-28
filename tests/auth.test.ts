import { beforeEach, describe, expect, it, vi } from "vitest";
import { loginByWechat } from "../miniprogram/services/auth";
import { authStore } from "../miniprogram/store/auth";

const apiMocks = vi.hoisted(() => ({
  wechatLogin: vi.fn(),
  getMe: vi.fn(),
}));

vi.mock("../miniprogram/api/user", () => apiMocks);

describe("login flow", () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    apiMocks.wechatLogin.mockReset();
    apiMocks.getMe.mockReset();
    vi.stubGlobal("wx", {
      login: ({ success }: { success: (r: { code: string }) => void }) =>
        success({ code: "one-use-code" }),
      getStorageSync: (key: string) => storage.get(key) || "",
      setStorageSync: (key: string, value: string) => storage.set(key, value),
      removeStorageSync: (key: string) => storage.delete(key),
    });
    authStore.clear();
  });

  it("在请求当前用户前持久化新 Token", async () => {
    const user = { id: "7", nickName: "Roamly 用户", icon: "" };
    apiMocks.wechatLogin.mockResolvedValue({
      code: "OK",
      message: "操作成功",
      data: {
        tokenType: "Bearer",
        accessToken: "new-token",
        expiresIn: 2592000,
      },
    });
    apiMocks.getMe.mockImplementation(async () => {
      expect(storage.get("roamly_wx_token_v1_cloud_dev")).toBe("new-token");
      return { code: "OK", message: "操作成功", data: user };
    });

    await expect(loginByWechat()).resolves.toEqual(user);
    expect(apiMocks.wechatLogin).toHaveBeenCalledWith("one-use-code");
    expect(apiMocks.getMe).toHaveBeenCalledTimes(1);
    expect(authStore.token).toBe("new-token");
    expect(authStore.user).toEqual(user);
  });

  it("当前用户获取失败时清理新 Token", async () => {
    apiMocks.wechatLogin.mockResolvedValue({
      code: "OK",
      message: "操作成功",
      data: {
        tokenType: "Bearer",
        accessToken: "new-token",
        expiresIn: 2592000,
      },
    });
    apiMocks.getMe.mockRejectedValue(new Error("当前用户获取失败"));

    await expect(loginByWechat()).rejects.toThrow("当前用户获取失败");
    expect(storage.get("roamly_wx_token_v1_cloud_dev")).toBeUndefined();
    expect(authStore.token).toBe("");
    expect(authStore.user).toBeNull();
  });

  it("微信未授权或未返回凭证时不建立会话", async () => {
    vi.stubGlobal("wx", { login: ({ fail }: { fail: () => void }) => fail() });
    await expect(loginByWechat()).rejects.toThrow("微信登录未完成");
    expect(apiMocks.wechatLogin).not.toHaveBeenCalled();
  });
});
