import { setOwner } from "../config/env";
import * as userApi from "../api/user";
import { authStore } from "../store/auth";
import type { UserDTO } from "../types";

export async function loginByWechat(): Promise<UserDTO> {
  const code = await new Promise<string>((resolve, reject) =>
    wx.login({
      timeout: 8000,
      success: (result) =>
        result.code
          ? resolve(result.code)
          : reject(new Error("未获得微信登录凭证")),
      fail: () => reject(new Error("微信登录未完成，请稍后重试")),
    }),
  );
  return establishSession(await userApi.wechatLogin(code));
}

async function establishSession(
  tokenResult: Awaited<ReturnType<typeof userApi.wechatLogin>>,
): Promise<UserDTO> {
  if (!tokenResult.data) throw new Error("登录令牌为空");
  // 当前用户接口必须携带新 Token，因此先持久化会话，再发起认证请求。
  authStore.setToken(tokenResult.data.accessToken);
  try {
    const userResult = await userApi.getMe();
    if (!userResult.data) throw new Error("用户信息为空");
    setOwner(userResult.data.id);
    authStore.user = userResult.data;
    return userResult.data;
  } catch (error) {
    authStore.clear();
    throw error;
  }
}

export async function signOut(): Promise<void> {
  try {
    await userApi.logout();
  } finally {
    authStore.clear();
  }
}

export async function refreshCurrentUser(): Promise<UserDTO | null> {
  if (!authStore.isLoggedIn()) return null;
  const result = await userApi.getMe();
  if (result.data) setOwner(result.data.id);
  authStore.user = result.data;
  return result.data;
}
