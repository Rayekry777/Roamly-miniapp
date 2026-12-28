import { ApiError } from "../utils/request";
import { voiceRequest as call, eventId } from "./assistant-profile";
import { cityStore } from "../store/city";
import {
  shopDetailUrl,
  shopReviewsUrl,
  orderDetailUrl,
  voucherDetailUrl,
  voucherProductUrl,
  postDetailUrl,
} from "../utils/routes";

/** 限购等业务冲突不影响会话，网络中断或版本过期才需要同步上下文。 */
export function needsSessionSync(e: unknown): boolean {
  return (
    e instanceof ApiError && (e.statusCode === 0 || e.code === "VOICE_STALE")
  );
}

export const capabilities = [
  "turnProgress",
  "evidenceCards",
  "memory",
  "audioCapabilities",
  "turnEventsV1",
  "interruptV1",
  "historyV1",
  "routePatchV1",
  "comparisonV1",
  "turnEventsV2",
] as const;
type Capability = (typeof capabilities)[number];
export type Mode = "AI" | "BASIC";
export interface Session {
  sessionId: string;
  contextVersion: number;
  ticket?: string;
  audio: boolean;
  conversationId?: string;
  revision?: number;
  asr?: boolean;
  tts?: boolean;
  mode?: Mode;
  capabilities?: Capability[];
}
export function hasCapability(s: Session, feature: Capability) {
  return s.capabilities?.includes(feature) === true;
}
export function audioFeatures(s: Session) {
  const connected = !!(s.audio && s.ticket);
  const separate = hasCapability(s, "audioCapabilities");
  return {
    asr: connected && (!separate || s.asr === true),
    tts: connected && (!separate || s.tts === true),
  };
}
export type Origin =
  | { clearOrigin: true }
  | {
      originLatitude: number;
      originLongitude: number;
      originLabel: string;
    };
export interface Card {
  kind: string;
  id: string;
  shopId?: string;
  title: string;
  detail: string;
  payAmount?: number;
  actionId?: string;
  expiresAt?: string;
  longitude?: number;
  latitude?: number;
  travelMode?: "WALK" | "DRIVE";
  routeSeconds?: number;
  routeMeters?: number;
  originLabel?: string;
  minPeople?: number;
  maxPeople?: number;
  spiceLevel?: string;
  servingTemperature?: string;
}
export interface Reply {
  traceId?: string;
  filters?: Record<string, string>;
  question?: "QUANTITY" | "OBJECT";
  generation?: string;
  seq?: number;
  conversationId?: string;
  revision?: number;
  status?: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  stage?: "PLANNING" | "WEATHER" | "SEARCH" | "ROUTE" | "ANSWER";
  turnId?: string;
  pollAfterMs?: number;
  warnings?: string[];
  followUps?: string[];
  evidence?: string[];
  mode?: Mode;
  canTrade?: boolean;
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
export const turnId = eventId;
export function openSession(
  sourceType?: string,
  sourceId?: string,
  sessionId?: string,
  history?: {
    conversationId: string;
    expectedRevision: number;
    cityCode: string;
  },
) {
  const city = cityStore.getState();
  const coords =
    !history && city.selectionMode === "REAL_LOCATION"
      ? { longitude: city.longitude, latitude: city.latitude }
      : {};
  return call<Session>("/sessions", "POST", {
    clientCapabilities: capabilities,
    sessionId,
    cityCode: city.selectedCity?.code,
    ...coords,
    ...history,
    ...(sourceType && sourceId ? { sourceType, sourceId } : {}),
  });
}
export type TurnOptions = {
  routeSourceTurnId?: string;
  conversationId?: string;
  expectedRevision?: number;
  supersedesTurnId?: string;
  seenSeq?: number;
  pageContext?: { sourceType: string; sourceId: string };
  removedConditions?: string[];
};
export const ask = (
  s: Session,
  id: string,
  text: string,
  origin?: Origin,
  options?: TurnOptions,
) =>
  call<Reply>("/sessions/" + s.sessionId + "/turns", "POST", {
    turnId: id,
    text,
    contextVersion: s.contextVersion,
    ...options,
    ...(hasCapability(s, "evidenceCards") ? origin : undefined),
  });
export function compareTask(
  s: Session,
  id: string,
  method: "POST" | "GET" | "DELETE",
) {
  return call<{
    turnId: string;
    status: "RUNNING" | "COMPLETED" | "CANCELLED";
    summaries: string[];
  }>(
    "/sessions/" +
      encodeURIComponent(s.sessionId) +
      "/comparisons/" +
      encodeURIComponent(id),
    method,
  );
}
export const lookupTurn = (s: Session, id: string) =>
  call<Reply>(
    "/sessions/" +
      encodeURIComponent(s.sessionId) +
      "/turns/" +
      encodeURIComponent(id),
    "GET",
  );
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
  const button =
    c.kind === "CANCEL_PREVIEW"
      ? "确认取消订单"
      : c.kind === "ORDER_PREVIEW"
        ? "确认下单"
        : "";
  const target =
    (c.kind === "SHOP" || c.kind === "PRODUCT") &&
    typeof c.longitude === "number" &&
    typeof c.latitude === "number" &&
    Math.abs(c.longitude) <= 180 &&
    Math.abs(c.latitude) <= 90;
  const mode =
    c.travelMode === "WALK" ? "步行" : c.travelMode === "DRIVE" ? "驾车" : "";
  const route =
    target &&
    c.originLabel?.trim() &&
    mode &&
    typeof c.routeSeconds === "number" &&
    c.routeSeconds > 0 &&
    typeof c.routeMeters === "number" &&
    c.routeMeters > 0
      ? "从" +
        c.originLabel +
        "出发 · " +
        mode +
        "约" +
        Math.ceil(c.routeSeconds / 60) +
        "分钟 · " +
        (c.routeMeters >= 1000
          ? (c.routeMeters / 1000).toFixed(1) + "公里"
          : Math.round(c.routeMeters) + "米")
      : "";
  const expiry = c.expiresAt ? new Date(c.expiresAt) : null;
  const people =
    c.minPeople && c.maxPeople && c.minPeople > 0 && c.maxPeople >= c.minPeople
      ? (c.minPeople === c.maxPeople
          ? String(c.minPeople)
          : c.minPeople + "–" + c.maxPeople) + " 人适用"
      : "";
  const dining =
    c.kind === "PRODUCT"
      ? [
          people,
          c.spiceLevel === "NONE" ? "不辣" : "",
          c.servingTemperature === "HOT"
            ? "热食"
            : c.servingTemperature === "COLD"
              ? "冷食"
              : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  return {
    ...c,
    dining,
    actionId: button ? c.actionId || "" : "",
    expiry:
      expiry && Number.isFinite(expiry.getTime())
        ? [expiry.getHours(), expiry.getMinutes(), expiry.getSeconds()]
            .map((v) => String(v).padStart(2, "0"))
            .join(":")
        : "",
    route,
    target,
    tag: tags[c.kind] || "详情",
    url: destination(c),
    amount:
      c.payAmount == null
        ? ""
        : (c.kind === "SHOP" ? "人均 " : "") +
          "¥" +
          (c.payAmount / 100).toFixed(2),
    button,
  };
}

export function activePreview(r: Reply, now = Date.now()) {
  const c = r.cards[0];
  if (
    r.mode !== "AI" ||
    r.canTrade !== true ||
    r.status !== "COMPLETED" ||
    r.cards.length !== 1 ||
    !c?.actionId ||
    c.actionId !== r.activeActionId ||
    (c.kind !== "ORDER_PREVIEW" && c.kind !== "CANCEL_PREVIEW") ||
    !c.expiresAt ||
    !(Date.parse(c.expiresAt) > now)
  )
    return;
  return c;
}

export function progressText(r: Reply) {
  const stages = {
    PLANNING: "正在梳理需求",
    WEATHER: "正在查询天气",
    SEARCH: "正在查找合适的门店与套餐",
    ROUTE: "正在计算路线",
    ANSWER: "正在整理建议",
  };
  return (r.stage && stages[r.stage]) || r.caption?.trim() || "正在查询…";
}
export function followUps(items?: string[]) {
  return [
    ...new Set(
      (items || []).filter(
        (t) =>
          typeof t === "string" &&
          t.trim() &&
          t.length <= 60 &&
          !/下单|购买|买|支付|取消|确认|退款|删除|来[一二两三四五六七八九十0-9]+份/.test(
            t,
          ),
      ),
    ),
  ].slice(0, 3);
}

export const cancelTurn = (
  s: Session,
  id: string,
  generation: string,
  seenSeq: number,
) =>
  call<Reply>(
    "/sessions/" +
      encodeURIComponent(s.sessionId) +
      "/turns/" +
      encodeURIComponent(id) +
      "/cancel",
    "POST",
    { ...(generation ? { generation } : {}), seenSeq },
  );
export interface Conversation {
  conversationId: string;
  cityCode: string;
  title: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  activeTurnId?: string;
}
export interface SavedMessage {
  messageId: string;
  turnId: string;
  ordinal: number;
  role: "USER" | "ASSISTANT";
  status: "GENERATING" | "DONE" | "STOPPED" | "FAILED";
  text: string;
  cards: Card[];
  createdAt: string;
}
export type HistoryPage = {
  conversation: Conversation;
  items: SavedMessage[];
  nextBefore?: number;
};
export const createConversation = (cityCode: string, createRequestId: string) =>
  call<Conversation>("/conversations", "POST", { cityCode, createRequestId });
export const listConversations = (cursor?: string) =>
  call<{ items: Conversation[]; nextCursor?: string }>(
    "/conversations",
    "GET",
    { limit: 20, ...(cursor ? { cursor } : {}) },
  );
const conversationPath = (id: string) =>
  "/conversations/" + encodeURIComponent(id);
export const readConversation = (id: string, before?: number) =>
  call<HistoryPage>(conversationPath(id) + "/messages", "GET", {
    limit: 30,
    ...(before != null ? { before } : {}),
  });
export const renameConversation = (c: Conversation, title: string) =>
  call<Conversation>(conversationPath(c.conversationId), "PUT", {
    title,
    expectedRevision: c.revision,
  });
export const deleteConversation = (c: Conversation) =>
  call<boolean>(
    conversationPath(c.conversationId) + "?expectedRevision=" + c.revision,
    "DELETE",
  );
