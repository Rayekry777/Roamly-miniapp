type EnvVersion = "develop" | "trial" | "release";
interface EnvironmentConfig {
  apiBaseUrl: string;
  assetBaseUrl: string;
}

const developGateway = "http://192.168.126.129:18080";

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

export function getEnvironment(): EnvironmentConfig {
  let version: EnvVersion = "develop";
  try {
    version = wx.getAccountInfoSync().miniProgram.envVersion || "develop";
  } catch {
    version = "develop";
  }
  return environments[version];
}

/** 开发网关单独保存会话和待删除资产，保留原环境数据。 */
export function backendStorageKey(key: string): string {
  return getEnvironment() === environments.develop ? key + "_cloud_dev" : key;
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
