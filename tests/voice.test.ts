import { describe, expect, it, vi } from "vitest";
import {
  display,
  destination,
  needsSessionSync,
  type Card,
} from "../miniprogram/package-ai/services/assistant";
import { AudioChannel } from "../miniprogram/package-ai/services/audio";
import { wav } from "../miniprogram/package-ai/utils/pcm";
import { ApiError } from "../miniprogram/utils/request";

describe("语音助手", () => {
  it("限购后仍可继续对话，仅网络异常和会话失效需要重连", () => {
    expect(
      needsSessionSync(
        new ApiError("限购", 409, "VOUCHER_PURCHASE_LIMIT_REACHED"),
      ),
    ).toBe(false);
    expect(needsSessionSync(new ApiError("超时"))).toBe(true);
    expect(needsSessionSync(new ApiError("过期", 409, "VOICE_STALE"))).toBe(
      true,
    );
  });
  it("券价以分展示且保留长 ID", () => {
    const card: Card = {
      kind: "PRODUCT",
      id: "9223372036854775801",
      title: "双人套餐",
      detail: "",
      payAmount: 12800,
    };
    expect(display(card).amount).toBe("¥128.00");
    expect(destination(card)).toContain("9223372036854775801");
    expect(display({ ...card, kind: "SHOP", payAmount: 8000 }).amount).toBe(
      "人均 ¥80.00",
    );
  });
  it("交易卡不能通过商品详情跳转执行", () => {
    for (const kind of ["CANCEL_PREVIEW", "ORDER_PREVIEW"]) {
      const c = display({
        kind,
        id: "33",
        title: "订单",
        detail: "",
        actionId: "x",
      });
      expect(c.url).toBe("");
      expect(c.button).toBe(
        kind === "CANCEL_PREVIEW" ? "确认取消订单" : "确认下单",
      );
    }
  });
  it("16 kHz PCM 片段按顺序播放", () => {
    const audio = new DataView(
      wav([new Uint8Array([1, 2]).buffer, new Uint8Array([3, 4]).buffer]),
    );
    expect(audio.getUint32(24, true)).toBe(16000);
    expect(audio.getUint16(22, true)).toBe(1);
    expect(audio.getUint16(34, true)).toBe(16);
    expect(audio.getUint32(40, true)).toBe(4);
    expect(audio.getUint32(44, false)).toBe(0x01020304);
  });
  it("中断与重连后丢弃旧连接的迟到语音事件", () => {
    let receive!: (event: { data: string }) => void;
    const finished = vi.fn();
    const failed = vi.fn();
    const send = vi.fn();
    const callbacks = {
      ready: vi.fn(),
      partial: vi.fn(),
      final: finished,
      error: failed,
    };
    vi.stubGlobal("wx", {
      getStorageSync: () => "token",
      connectSocket: () => ({
        onMessage: (fn: typeof receive) => {
          receive = fn;
        },
        onError: vi.fn(),
        onClose: vi.fn(),
        close: vi.fn(),
        send,
      }),
    });
    try {
      const first = new AudioChannel("one", callbacks);
      first.speak("old");
      const stale = receive;
      first.stop();
      const result = {
        data: JSON.stringify({
          type: "asr.final",
          turnId: "old",
          text: "买两份",
        }),
      };
      stale(result);
      expect(send.mock.calls.map(([e]) => JSON.parse(e.data).type)).toEqual([
        "speak",
        "interrupt",
      ]);
      first.close();
      const second = new AudioChannel("two", callbacks);
      second.speak("new");
      stale(result);
      receive(result);
      expect(finished).not.toHaveBeenCalled();
      expect(failed).not.toHaveBeenCalled();
      second.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
