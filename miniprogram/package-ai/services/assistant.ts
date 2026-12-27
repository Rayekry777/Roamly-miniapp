import { ApiError, request } from "../../utils/request";
import { cityStore } from "../../store/city";
import {
  shopDetailUrl,
  shopReviewsUrl,
  orderDetailUrl,
  voucherDetailUrl,
  voucherProductUrl,
  postDetailUrl,
} from "../../utils/routes";

/** 限购等业务冲突不影响会话，网络中断或版本过期才需要同步上下文。 */
export function needsSessionSync(e: unknown): boolean {
  return (
    e instanceof ApiError && (e.statusCode === 0 || e.code === "VOICE_STALE")
  );
}

export interface Session {
  sessionId: string;
  contextVersion: number;
  ticket?: string;
  audio: boolean;
}
export interface Card {
  kind: string;
  id: string;
  shopId?: string;
  title: string;
  detail: string;
  payAmount?: number;
  actionId?: string;
  expiresAt?: string;
}
export interface Reply {
  activeActionId?: string;
  caption: string;
  cards: Card[];
  contextVersion: number;
}
export interface Outcome {
  actionId: string;
  status: string;
  orderId?: string;
  orderStatus?: string;
}
export const turnId = () =>
  Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
const root = "/v1/voice";
async function call<T>(
  path: string,
  method: "POST" | "GET" | "DELETE",
  data?: Record<string, unknown>,
) {
  const res = await request<T>(root + path, {
    method,
    data,
    dedupe: false,
    showError: false,
  });
  if (res.data == null) throw new Error("助手未返回结果");
  return res.data;
}
export function openSession(
  sourceType?: string,
  sourceId?: string,
  sessionId?: string,
) {
  const city = cityStore.getState();
  const coords =
    city.selectionMode === "REAL_LOCATION"
      ? { longitude: city.longitude, latitude: city.latitude }
      : {};
  return call<Session>("/sessions", "POST", {
    sessionId,
    cityCode: city.selectedCity?.code,
    ...coords,
    ...(sourceType && sourceId ? { sourceType, sourceId } : {}),
  });
}
export const ask = (s: Session, id: string, text: string) =>
  call<Reply>("/sessions/" + s.sessionId + "/turns", "POST", {
    turnId: id,
    text,
    contextVersion: s.contextVersion,
  });
export const closeSession = (s: Session) =>
  call<boolean>("/sessions/" + s.sessionId, "DELETE");
export const confirmAction = (s: Session, id: string) =>
  call<Outcome>("/actions/" + encodeURIComponent(id) + "/confirm", "POST", {
    sessionId: s.sessionId,
  });
export const lookupAction = (id: string) =>
  call<Outcome>("/actions/" + encodeURIComponent(id), "GET");

export function destination(c: Card): string {
  switch (c.kind) {
    case "SHOP":
      return shopDetailUrl(c.id);
    case "PRODUCT":
      return voucherProductUrl(c.id);
    case "ORDER":
      return orderDetailUrl(c.id);
    case "VOUCHER":
      return voucherDetailUrl(c.id);
    case "REVIEW":
      return shopReviewsUrl(c.shopId || "");
    case "POST":
      return postDetailUrl(c.id);
    default:
      return "";
  }
}
export function display(c: Card) {
  const tags: Record<string, string> = {
    SHOP: "门店",
    PRODUCT: "团购",
    ORDER: "订单",
    POST: "探店",
    REVIEW: "点评",
    VOUCHER: "券包",
    ORDER_PREVIEW: "确认购买",
    CANCEL_PREVIEW: "确认取消",
  };
  return {
    ...c,
    tag: tags[c.kind] || "详情",
    url: destination(c),
    amount:
      c.payAmount == null
        ? ""
        : (c.kind === "SHOP" ? "人均 " : "") +
          "¥" +
          (c.payAmount / 100).toFixed(2),
    button: c.kind === "CANCEL_PREVIEW" ? "确认取消订单" : "确认下单",
  };
}
