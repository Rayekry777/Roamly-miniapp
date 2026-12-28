import { it, expect, vi, afterEach } from "vitest";
afterEach(() => {
  vi.doUnmock("../miniprogram/config/dev-target");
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
  expect(storage.get("roamly_wx_token_v1_mono_dev")).toBe("test");
  expect(storage.get("roamly_wx_token_v1_cloud_dev")).toBeUndefined();
  env.startupDetection();
  expect(request).toHaveBeenCalledTimes(2);
});
it("有微服务会话时跳过自动探测", async () => {
  const { storage, request } = setup();
  const env = await import("../miniprogram/config/env");
  storage.set(env.backendStorageKey("roamly_wx_token_v1"), "existing");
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

it("更换微服务主机或端口后不读取旧会话、用户和草稿，切回原网关仍保留数据", async () => {
  const { storage } = setup();
  async function loadTarget(developGateway: string) {
    vi.resetModules();
    vi.doMock("../miniprogram/config/dev-target", () => ({ developGateway }));
    const env = await import("../miniprogram/config/env");
    const { session } = await import("../miniprogram/utils/session");
    return { env, session };
  }

  const first = await loadTarget("http://192.168.126.129:18080");
  first.session.setToken("first");
  expect(storage.get("roamly_wx_token_v1_cloud_dev")).toBe("first");
  first.env.setOwner("11");
  storage.set(first.env.personalKey("draft"), "original");

  for (const gateway of [
    "http://192.168.126.130:18080",
    "http://192.168.126.130:28080",
  ]) {
    const { env, session } = await loadTarget(gateway);
    expect(session.getToken()).toBe("");
    expect(
      storage.get(env.backendStorageKey("roamly_local_owner")),
    ).toBeUndefined();
    expect(env.developmentStorageKey("draft", "mono")).toBe("draft_mono_dev");
    env.setOwner("11");
    expect(storage.get(env.personalKey("draft"))).toBeUndefined();
    storage.set(env.personalKey("draft"), "other");
    session.setToken("other");
  }

  const restored = await loadTarget("http://192.168.126.129:18080");
  expect(restored.session.getToken()).toBe("first");
  expect(storage.get(restored.env.personalKey("draft"))).toBe("original");
});

it("调试中心切换至新网关时清理目标会话，不触碰其他网关的数据", async () => {
  const { storage, request } = setup();
  vi.doMock("../miniprogram/config/dev-target", () => ({
    developGateway: "http://192.168.126.130:18080",
  }));
  storage.set("roamly.dev.environment", "mono");
  const env = await import("../miniprogram/config/env");
  const key = (name: string) => env.developmentStorageKey(name, "cloud");
  storage.set("roamly_wx_token_v1_cloud_dev", "legacy");
  storage.set(key("roamly_wx_token_v1"), "new");
  storage.set(key("roamly_local_owner"), "11");
  request.mockImplementation(({ success }) =>
    success({ statusCode: 200, data: { code: "OK" } }),
  );
  const restartMiniProgram = vi.fn();
  Object.assign(wx, {
    removeStorageSync: (name: string) => storage.delete(name),
    restartMiniProgram,
  });
  const register = vi.fn();
  vi.stubGlobal("Page", register);
  await import("../miniprogram/pages/debug/index");
  await register.mock.calls[0]![0].confirmSwitch.call({
    data: { target: "cloud", busy: false },
    setData: vi.fn(),
  });
  expect(restartMiniProgram).toHaveBeenCalledOnce();
  expect(storage.get("roamly_wx_token_v1_cloud_dev")).toBe("legacy");
  expect(storage.has(key("roamly_wx_token_v1"))).toBe(false);
  expect(storage.has(key("roamly_local_owner"))).toBe(false);
});
