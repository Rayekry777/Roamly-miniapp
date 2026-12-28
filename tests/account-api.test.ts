import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  wechatLogin,
  getCurrentProfile,
  getPublicProfile,
  updateAvatar,
  updateNickname,
  updateProfile,
} from "../miniprogram/api/user";

const requestMock = vi.hoisted(() => vi.fn());
vi.mock("../miniprogram/utils/request", () => ({ request: requestMock }));

describe("consumer account APIs", () => {
  beforeEach(() => {
    requestMock.mockReset();
    requestMock.mockResolvedValue({
      code: "OK",
      message: "操作成功",
      data: null,
    });
  });

  it("separates private profile from anonymous public profile", async () => {
    await getCurrentProfile();
    await getPublicProfile("7");

    expect(requestMock).toHaveBeenNthCalledWith(1, "/v1/users/me/profile");
    expect(requestMock).toHaveBeenNthCalledWith(2, "/v1/users/7/profile", {
      auth: "public",
    });
  });

  it("uses dedicated endpoints for profile fields", async () => {
    await updateNickname("新的昵称");
    await updateAvatar("99");
    await updateProfile("UNDISCLOSED", null);

    expect(requestMock).toHaveBeenNthCalledWith(1, "/v1/users/me/nickname", {
      method: "PUT",
      data: { nickName: "新的昵称" },
      dedupe: false,
    });
    expect(requestMock).toHaveBeenNthCalledWith(2, "/v1/users/me/avatar", {
      method: "PUT",
      data: { mediaId: "99" },
      dedupe: false,
    });
    expect(requestMock).toHaveBeenNthCalledWith(3, "/v1/users/me/profile", {
      method: "PUT",
      data: { gender: "UNDISCLOSED", birthday: null },
      dedupe: false,
    });
  });

  it("only submits the one-time code to the selected environment", async () => {
    await wechatLogin("one-use-code");
    expect(requestMock).toHaveBeenCalledWith("/v1/auth/wechat-sessions", {
      method: "POST",
      auth: "public",
      dedupe: false,
      data: { code: "one-use-code" },
    });
  });
});
