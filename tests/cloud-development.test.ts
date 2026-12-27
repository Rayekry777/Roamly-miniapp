import { afterEach, expect, it, vi } from "vitest";
import {
  backendStorageKey,
  getEnvironment,
  voiceSocketUrl,
} from "../miniprogram/config/env";
import { photoCredit } from "../miniprogram/utils/curated-photos";
import { session } from "../miniprogram/utils/session";

afterEach(() => vi.unstubAllGlobals());

it("开发版隔离单体会话，保留网关的 API 和媒体路径", () => {
  vi.stubGlobal("wx", {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    getStorageSync: (key: string) => (key === "roamly_satoken_v1" ? "old" : ""),
  });
  expect(session.getToken()).toBe("");
  expect(getEnvironment()).toEqual({
    apiBaseUrl: "http://192.168.126.129:18080/api",
    assetBaseUrl: "http://192.168.126.129:18080",
  });
  expect(voiceSocketUrl()).toBe("ws://192.168.126.129:18080/api/v1/voice/ws");
});

it.each(["trial", "release"])("%s 保留原来的 HTTPS 地址和会话键", (version) => {
  vi.stubGlobal("wx", {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: version } }),
  });
  expect(getEnvironment().apiBaseUrl).toMatch(/^https:\/\//);
  expect(backendStorageKey("roamly_satoken_v1")).toBe("roamly_satoken_v1");
});

it("微服务按年月存储的媒体沿用图片署名", () => {
  const file = "7097961dfed3305e.jpg";
  const credit = photoCredit("/media/user/curated/" + file);
  expect(credit).toBeTruthy();
  expect(photoCredit("/media/user/post/571/2026/12/curated-1-" + file)).toBe(
    credit,
  );
});
