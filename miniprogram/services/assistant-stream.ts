import { markTiming } from "../store/turn-metrics";
import { getEnvironment } from "../config/env";
import { session } from "../utils/session";
import type { Card, Reply } from "./assistant";

export type RoutePatch = Pick<
  Card,
  | "kind"
  | "id"
  | "shopId"
  | "longitude"
  | "latitude"
  | "routeMeters"
  | "routeSeconds"
  | "travelMode"
  | "originLabel"
>;
type Block = { blockId: string; ordinal: number };
export type TurnEvent = { turnId: string; generation: string; seq: number } & (
  | { type: "stage"; payload: { stage: Reply["stage"] } }
  | { type: "text"; payload: Block & { text: string } }
  | { type: "card"; payload: Block & { card: Card } }
  | {
      type: "routePatch";
      payload: { sourceTurnId: string; patches: RoutePatch[] };
    }
  | { type: "warning"; payload: { text: string } }
  | { type: "followUps"; payload: { items: string[] } }
  | { type: "done" | "failed" | "cancelled"; payload: Partial<Reply> }
);
const MAX_LINE = 64 * 1024;
const MAX_TURN = 2 * 1024 * 1024;
const escapes = Array.from(
  { length: 256 },
  (_, i) => "%" + i.toString(16).padStart(2, "0"),
);
/** 不假设真机提供 TextDecoder。先扫描换行字节，整行到齐后严格解码 UTF-8。 */
export class TurnDecoder {
  private buffer = new Uint8Array(MAX_LINE);
  private used = 0;
  private bytes = 0;
  done = false;
  constructor(
    private turnId: string,
    private generation: string,
    public seq: number,
    private emit: (event: TurnEvent) => void,
  ) {}
  push(chunk: ArrayBuffer) {
    if (this.done) return;
    this.bytes += chunk.byteLength;
    if (this.bytes > MAX_TURN) throw Error("消息过长");
    for (const byte of new Uint8Array(chunk)) {
      if (byte !== 10) {
        if (this.used >= MAX_LINE) throw Error("片段过长");
        this.buffer[this.used++] = byte;
      } else {
        this.line();
        if (this.done) break;
      }
    }
  }
  finish() {
    if (!this.done && this.used) this.line();
  }
  private line() {
    let encoded = "";
    for (let i = 0; i < this.used; i++) encoded += escapes[this.buffer[i]!]!;
    this.used = 0;
    const raw = decodeURIComponent(encoded).trim();
    if (!raw) return;
    const event = JSON.parse(raw) as TurnEvent;
    if (
      event?.turnId !== this.turnId ||
      event.generation !== this.generation ||
      !Number.isSafeInteger(event.seq)
    )
      throw Error("轮次信息不符");
    if (event.seq <= this.seq) return;
    if (event.seq !== this.seq + 1) throw Error("缺少片段");
    if (
      !event.payload ||
      ![
        "stage",
        "text",
        "card",
        "warning",
        "routePatch",
        "followUps",
        "done",
        "failed",
        "cancelled",
      ].includes(event.type)
    )
      throw Error("无法识别的片段");
    if (event.type === "routePatch") {
      const { sourceTurnId, patches } = event.payload;
      if (
        !/^[A-Za-z0-9_-]{1,64}$/.test(sourceTurnId) ||
        !Array.isArray(patches) ||
        patches.length > 20 ||
        patches.some((p) => !p?.id || !["SHOP", "PRODUCT"].includes(p.kind))
      )
        throw Error("路线补查信息无效");
    }
    if (event.type === "card" || event.type === "text") {
      if (!event.payload.blockId || !Number.isInteger(event.payload.ordinal))
        throw Error("内容编号缺失");
      if (event.type === "text" && typeof event.payload.text !== "string")
        throw Error("文字无效");
      if (
        event.type === "card" &&
        (!event.payload.card?.kind || !event.payload.card?.id)
      )
        throw Error("卡片无效");
    }
    this.seq = event.seq;
    this.done =
      event.type === "done" ||
      event.type === "failed" ||
      event.type === "cancelled";
    this.emit(event);
  }
}
export type StreamEnd = "complete" | "retry" | "poll";
export type Subscription = { abort: () => void };
/** 每个订阅只读原轮。断开、代理整包、分块能力缺失均交由调用方降级为 GET。 */
export function subscribeTurn(
  id: string,
  turnId: string,
  generation: string,
  afterSeq: number,
  emit: (event: TurnEvent) => void,
  end: (result: StreamEnd) => void,
): Subscription {
  const token = session.getToken(),
    base = getEnvironment().apiBaseUrl;
  let received = false;
  let stopped = false,
    task: WechatMiniprogram.RequestTask | undefined;
  const current = () =>
    !stopped &&
    !!token &&
    token === session.getToken() &&
    base === getEnvironment().apiBaseUrl;
  const decoder = new TurnDecoder(turnId, generation, afterSeq, emit);
  const stop = (result?: StreamEnd) => {
    if (stopped) return;
    const active = current();
    stopped = true;
    task?.abort?.();
    if (result && active) Promise.resolve().then(() => end(result));
  };
  const subscription = { abort: () => stop() };
  if (!token) return subscription;
  try {
    task = wx.request({
      url:
        base +
        "/v1/voice/sessions/" +
        encodeURIComponent(id) +
        "/turns/" +
        encodeURIComponent(turnId) +
        "/events?afterSeq=" +
        afterSeq,
      method: "GET",
      header: {
        Authorization: "Bearer " + token,
        Accept: "application/x-ndjson",
      },
      enableChunked: true,
      responseType: "arraybuffer",
      dataType: "text",
      timeout: 39000,
      success(res) {
        if (!current()) return;
        if (res.statusCode !== 200 || !received) return stop("poll");
        try {
          decoder.finish();
          stop(decoder.done ? "complete" : "retry");
        } catch {
          stop("retry");
        }
      },
      fail() {
        stop("retry");
      },
    });
    if (typeof task?.onChunkReceived !== "function") {
      stop("poll");
      return subscription;
    }
    task.onHeadersReceived?.(({ statusCode, header }) => {
      const type = header?.["Content-Type"] || header?.["content-type"];
      if (
        (statusCode && statusCode !== 200) ||
        (type && !String(type).toLowerCase().includes("ndjson"))
      )
        stop("poll");
    });
    task.onChunkReceived(({ data }) => {
      received = true;
      if (!current()) return;
      try {
        markTiming(turnId, "首个数据块");
        decoder.push(data);
        if (decoder.done) stop("complete");
      } catch {
        stop("retry");
      }
    });
  } catch {
    stop("poll");
  }
  return subscription;
}
