import { setOwner } from "../config/env";
import {
  backendStorageKey,
  rememberBackend,
  activeBackend,
  voiceEntryEnabled,
} from "../config/env";
const TOKEN_KEY = () => backendStorageKey("roamly_wx_token_v1");

export const session = {
  getToken(): string {
    return wx.getStorageSync(TOKEN_KEY()) || "";
  },
  setToken(token: string): void {
    if (voiceEntryEnabled?.()) rememberBackend(activeBackend());
    wx.setStorageSync(TOKEN_KEY(), token);
  },
  clear(): void {
    wx.removeStorageSync(TOKEN_KEY());
    setOwner();
  },
};
