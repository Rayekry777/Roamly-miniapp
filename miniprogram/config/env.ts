import { developGateway } from "./dev-target";

type EnvVersion = "develop" | "trial" | "release";
interface EnvironmentConfig {
  apiBaseUrl: string;
  assetBaseUrl: string;
}

const environments: Record<EnvVersion, EnvironmentConfig> = {
  develop: {
    apiBaseUrl: `${developGateway}/api`,
    assetBaseUrl: developGateway,
  },
  trial: {
    apiBaseUrl: "https://test-api.example.com/api",
    assetBaseUrl: "https://test-api.example.com",
  },
  release: {
    apiBaseUrl: "https://api.example.com/api",
    assetBaseUrl: "https://api.example.com",
  },
};

export type Backend = "cloud" | "mono";
const mono: EnvironmentConfig = {
  apiBaseUrl: "http://127.0.0.1:8081",
  assetBaseUrl: "http://127.0.0.1:8081",
};
const selectionKey = "roamly.dev.environment";
let selected: Backend | undefined;
export function activeBackend(): Backend {
  if (!voiceEntryEnabled()) return "cloud";
  if (!selected)
    selected = wx.getStorageSync?.(selectionKey) === "mono" ? "mono" : "cloud";
  return selected;
}
export function rememberBackend(code: Backend) {
  if (voiceEntryEnabled() && (code === "mono" || code === "cloud"))
    wx.setStorageSync(selectionKey, code);
}
export async function detectBackends() {
  if (!voiceEntryEnabled()) return [];
  return Promise.all(
    (["cloud", "mono"] as const).map(async (code) => {
      const url = (code === "cloud" ? environments.develop : mono).apiBaseUrl;
      const started = Date.now();
      const online = await new Promise<boolean>((resolve) => {
        wx.request<{ code: string }>({
          url: url + "/v1/cities",
          timeout: 2500,
          success: (r) =>
            resolve(r.statusCode === 200 && r.data?.code === "OK"),
          fail: () => resolve(false),
        });
      });
      return { code, url, online, ms: Date.now() - started };
    }),
  );
}
let boot: Promise<void> | undefined;
export function startupDetection() {
  if (
    !voiceEntryEnabled() ||
    wx.getStorageSync(selectionKey) ||
    wx.getStorageSync(backendStorageKey("roamly_wx_token_v1"))
  )
    return;
  boot = detectBackends()
    .then((rows) => {
      const online = rows.filter((x) => x.online);
      if (online.length === 1) {
        selected = online[0]!.code;
        // 登录后固定目标，防止下一次冷启动误将会话发往另一个环境。
        if (wx.getStorageSync(backendStorageKey("roamly_wx_token_v1")))
          rememberBackend(selected);
      }
    })
    .catch(() => undefined)
    .finally(() => {
      boot = undefined;
    });
}
export const detecting = () => boot;
export function getEnvironment(): EnvironmentConfig {
  let version: EnvVersion = "develop";
  try {
    version = wx.getAccountInfoSync().miniProgram.envVersion || "develop";
  } catch {
    version = "develop";
  }
  return version === "develop" && activeBackend() === "mono"
    ? mono
    : environments[version];
}

// 旧开发会话只属于首次联调的网关。切换主机或端口后不能回读旧令牌与草稿。
const legacyCloudApi = "http://192.168.126.129:18080/api";
export function developmentStorageKey(key: string, backend: Backend): string {
  if (backend === "mono") return key + "_mono_dev";
  const api = environments.develop.apiBaseUrl;
  const suffix = api === legacyCloudApi ? "" : "@" + encodeURIComponent(api);
  return key + "_cloud_dev" + suffix;
}

export function backendStorageKey(key: string): string {
  const current = getEnvironment();
  if (current === environments.develop)
    return developmentStorageKey(key, "cloud");
  if (current === mono) return developmentStorageKey(key, "mono");
  return key;
}

/** 联调入口。体验和正式版在服务端与 WSS 域名验收后再开启。 */
export function voiceEntryEnabled(): boolean {
  try {
    return wx.getAccountInfoSync().miniProgram.envVersion === "develop";
  } catch {
    return false;
  }
}
export function voiceSocketUrl(): string {
  return getEnvironment().apiBaseUrl.replace(/^http/, "ws") + "/v1/voice/ws";
}

// 仅用当前环境的用户编号划分草稿及清理任务，不将登录令牌写入键名。
export function setOwner(id?: string | number) {
  const key = backendStorageKey("roamly_local_owner");
  if (id !== undefined) wx.setStorageSync(key, String(id));
  else wx.removeStorageSync(key);
}
export function personalKey(key: string) {
  const owner = wx.getStorageSync(backendStorageKey("roamly_local_owner"));
  return backendStorageKey(key) + (owner ? "_" + owner : "");
}
