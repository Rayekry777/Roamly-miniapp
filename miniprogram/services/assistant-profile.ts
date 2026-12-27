import { voiceEntryEnabled } from "../config/env";
import { ApiError, request } from "../utils/request";
import { session } from "../utils/session";

export async function voiceRequest<T>(
  path: string,
  method: "GET" | "PUT" | "DELETE" | "POST",
  data?: Record<string, unknown>,
): Promise<T> {
  const token = session.getToken();
  const res = await request<T>("/v1/voice" + path, {
    method,
    data,
    dedupe: false,
    showError: false,
  });
  if (!token || token !== session.getToken())
    throw new ApiError("登录状态已变化", 401, "UNAUTHORIZED");
  if (res.data == null) throw new Error("助手未返回结果");
  return res.data;
}

export const eventId = () =>
  Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);

export interface Preference {
  id: string;
  label: string;
  value: string;
  options: string[];
  source: string;
  updatedAt: string;
  version: number;
}
export interface Memories {
  version: number;
  learningEnabled: boolean;
  items: Preference[];
}

export const memories = () => voiceRequest<Memories>("/memories", "GET");
export const updateMemory = (id: string, version: number, value: string) =>
  voiceRequest<Memories>("/memories/" + encodeURIComponent(id), "PUT", {
    version,
    value,
  });
export const removeMemory = (id: string, version: number) =>
  voiceRequest<Memories>(
    "/memories/" + encodeURIComponent(id) + "?version=" + version,
    "DELETE",
  );
export const clearMemory = (version: number) =>
  voiceRequest<Memories>("/memories?version=" + version, "DELETE");
export const setLearning = (version: number, learningEnabled: boolean) =>
  voiceRequest<Memories>("/memory-settings", "PUT", {
    version,
    learningEnabled,
  });
type Favorites = { shopIds: string[] };
export const favorites = () => voiceRequest<Favorites>("/favorites", "GET");
export const favoriteShop = (shopId: string, save: boolean) =>
  voiceRequest<Favorites>(
    "/favorites/" + encodeURIComponent(shopId),
    save ? "PUT" : "DELETE",
  );

// 同一详情页仅采集一次，不按页面刷新次数计数。不缓存登录态、浏览内容或偏好。
export async function observeDetail(
  targetType: "SHOP" | "PRODUCT",
  targetId: string,
  id: string,
  active: () => boolean,
) {
  if (!voiceEntryEnabled() || !session.getToken() || !active()) return;
  try {
    // 能力探测兼容旧服务，未启用助手的环境不展示收藏。
    const { learningEnabled } = await memories();
    if (!active() || typeof learningEnabled !== "boolean") return;
    if (learningEnabled) {
      void voiceRequest("/signals", "POST", {
        eventId: id,
        targetType,
        targetId,
      }).catch(() => {});
    }
    if (targetType === "SHOP")
      return (await favorites()).shopIds.includes(targetId);
  } catch {
    // 个性化不可用时仍可浏览公开详情，绝不补发旧的浏览记录。
  }
}
