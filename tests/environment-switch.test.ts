import { it, expect, vi, afterEach } from "vitest";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
function setup(version = "develop") {
  const storage = new Map<string, string>();
  const request = vi.fn(({ success, url }) =>
    success({
      statusCode: url.includes("8081") ? 200 : 503,
      data: { code: "OK" },
    }),
  );
  vi.stubGlobal("wx", {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: version } }),
    getStorageSync: (key: string) => storage.get(key),
    setStorageSync: (key: string, value: string) => storage.set(key, value),
    request,
  });
  return { storage, request };
}
it("只有单体在线时同时切换 API、图片与语音，登录后锁定环境", async () => {
  const { request, storage } = setup();
  const env = await import("../miniprogram/config/env");
  env.startupDetection();
  await env.detecting();
  expect(env.getEnvironment().apiBaseUrl).toBe("http://127.0.0.1:8081");
  expect(env.voiceSocketUrl()).toBe("ws://127.0.0.1:8081/v1/voice/ws");
  expect(env.getEnvironment().assetBaseUrl).toBe(
    env.getEnvironment().apiBaseUrl,
  );
  const { session } = await import("../miniprogram/utils/session");
  session.setToken("test");
  expect(storage.get("roamly_satoken_v1_mono_dev")).toBe("test");
  expect(storage.get("roamly_satoken_v1_cloud_dev")).toBeUndefined();
  env.startupDetection();
  expect(request).toHaveBeenCalledTimes(2);
});
it("有微服务会话时跳过自动探测", async () => {
  const { storage, request } = setup();
  storage.set("roamly_satoken_v1_cloud_dev", "existing");
  const env = await import("../miniprogram/config/env");
  env.startupDetection();
  expect(request).not.toHaveBeenCalled();
  expect(env.activeBackend()).toBe("cloud");
});
it("正式版忽略开发环境设置", async () => {
  const { request, storage } = setup("release");
  storage.set("roamly.dev.environment", "mono");
  const env = await import("../miniprogram/config/env");
  env.startupDetection();
  expect(request).not.toHaveBeenCalled();
  expect(env.getEnvironment().apiBaseUrl).toMatch(/^https:/);
  expect(env.backendStorageKey("draft")).toBe("draft");
});
it("同一环境不同账号的草稿和临时媒体隔离", async () => {
  setup();
  const env = await import("../miniprogram/config/env");
  env.setOwner("11");
  const first = env.personalKey("draft");
  env.setOwner("22");
  expect(env.personalKey("draft")).not.toEqual(first);
});
