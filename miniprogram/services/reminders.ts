import { listMyOrders } from "../api/order";
import { listMyRefunds } from "../api/refund";
import { listMyVouchers } from "../api/user-voucher";
import {
  listMyCustomerServiceMessages,
  listMyCustomerServiceTickets,
} from "../api/customer-service";
import { personalKey, activeBackend } from "../config/env";
import { session } from "../utils/session";
import type {
  PageResult,
  Result,
  UserVoucherResponse,
  VoucherOrderResponse,
  VoucherRefundResponse,
} from "../types";

export const topics = ["待支付", "券到期", "订单状态", "退款进度", "客服回复"];
export interface Reminder {
  key: string;
  title: string;
  detail: string;
  url: string;
  topic: number;
  until?: number;
}
type Source<T> = (page: number) => Promise<Result<PageResult<T>>>;
const day = 86400000;
const when = (s?: string) =>
  s
    ? Date.parse(
        s.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(s) ? "" : "+08:00"),
      )
    : NaN;
const ref = (value: string | number) => encodeURIComponent(String(value));
const recent = (s: string | undefined, now: number) =>
  when(s) <= now && when(s) > now - day * 7;

export function orderReminder(
  o: VoucherOrderResponse,
  now: number,
): Reminder | undefined {
  const url = "/package-order/pages/detail/index?id=" + ref(o.id);
  const key = "order:" + o.id + ":" + o.status;
  if (o.status === "PENDING_PAYMENT") {
    const until = when(o.paymentExpireTime || o.expireTime);
    if (!(until > now && until <= now + 300000)) return;
    return {
      key,
      url,
      topic: 0,
      title: "订单即将超时",
      detail: o.productTitle + " · 剩余不足 5 分钟，请核对后手动支付",
      until,
    };
  }
  if (o.status === "PAID" && recent(o.paidTime, now))
    return { key, url, topic: 2, title: "订单已支付", detail: o.productTitle };
  if (o.status === "CANCELED" && recent(o.cancelledTime || o.createdTime, now))
    return { key, url, topic: 2, title: "订单已取消", detail: o.productTitle };
}
export function voucherReminder(
  v: UserVoucherResponse,
  now: number,
): Reminder | undefined {
  const until = when(v.expireTime);
  if (
    !["UNUSED", "PARTIALLY_USED"].includes(v.status) ||
    !(until > now && until <= now + 7 * day) ||
    (v.validFrom && !(when(v.validFrom) <= now))
  )
    return;
  const urgent = until - now <= day;
  return {
    topic: 1,
    key: "voucher:" + v.id + ":" + until + ":" + urgent,
    until,
    title: urgent ? "券将在 24 小时内到期" : "券将在 7 天内到期",
    detail: v.productTitle,
    url: "/package-voucher/pages/wallet/index",
  };
}
export function refundReminder(
  r: VoucherRefundResponse,
  now: number,
): Reminder | undefined {
  if (
    !recent(r.processedTime || r.executionStartedTime || r.requestedTime, now)
  )
    return;
  const state = r.executionStatus || r.status;
  const title =
    r.executionStatus === "SUCCESS"
      ? "本笔退款已成功"
      : r.decisionStatus === "REJECTED"
        ? "退款申请未通过"
        : "退款进度有更新";
  return {
    key: "refund:" + r.id + ":" + state + ":" + r.decisionStatus,
    topic: 3,
    title,
    detail: "请查看本笔退款的最新处理进度",
    url: "/package-order/pages/refund-detail/index?id=" + ref(r.id),
  };
}

export function audience() {
  const token = session.getToken(),
    backend = activeBackend(),
    key = personalKey("reminders_v1");
  return {
    key,
    valid: () =>
      !!token &&
      token === session.getToken() &&
      backend === activeBackend() &&
      key === personalKey("reminders_v1"),
  };
}
export function dismiss(item: Reminder) {
  const key = personalKey("reminders_v1");
  const seen: string[] = wx.getStorageSync(key) || [];
  wx.setStorageSync(
    key,
    [item.key, ...seen.filter((k) => k !== item.key)].slice(0, 300),
  );
}
export async function collectReminders(scope: ReturnType<typeof audience>) {
  const seen = new Set<string>(wx.getStorageSync(scope.key) || []);
  const output = new Map<string, Reminder>();
  let incomplete = false;
  const add = (item?: Reminder) => {
    if (item && !seen.has(item.key)) output.set(item.key, item);
  };
  async function pages<T>(
    read: Source<T>,
    visit: (item: T) => void | Promise<void>,
  ) {
    let count = 0;
    for (let page = 1; page <= 30; page++) {
      if (!scope.valid()) return;
      const result = (await read(page)).data;
      if (!result) throw new Error("提醒查询未完成");
      for (const item of result.items) {
        if (!scope.valid()) return;
        await visit(item);
      }
      count += result.items.length;
      if (count >= result.total) return;
      if (!result.items.length) break;
    }
    incomplete = true;
  }
  const now = Date.now();
  const tasks = await Promise.allSettled([
    pages(
      (page) => listMyOrders({ page, size: 20 }),
      (o) => add(orderReminder(o, now)),
    ),
    pages(
      (page) => listMyVouchers({ page, size: 20 }),
      (v) => add(voucherReminder(v, now)),
    ),
    pages(
      (page) => listMyRefunds({ page, size: 20 }),
      (r) => add(refundReminder(r, now)),
    ),
    pages(
      (page) => listMyCustomerServiceTickets(page, 20),
      async (ticket) => {
        if (!ticket.unreadCount) return;
        const data = (await listMyCustomerServiceMessages(ticket.id)).data;
        if (!data) throw new Error("未能核对回复");
        const msg = data.items
          .filter(
            (m) =>
              m.ticketId === ticket.id &&
              m.senderType === "ADMIN" &&
              m.visibility === "PUBLIC",
          )
          .sort((a, b) => when(b.createTime) - when(a.createTime))[0];
        if (msg)
          add({
            topic: 4,
            key: "support:" + msg.id,
            title: "平台客服已回复",
            detail: "点击查看最新公开回复",
            url:
              "/package-user/pages/customer-service/detail?id=" +
              ref(ticket.id),
          });
      },
    ),
  ]);
  const items = Array.from(output.values())
    .filter((x) => !x.until || x.until > Date.now())
    .sort(
      (a, b) =>
        (a.until || Infinity) - (b.until || Infinity) || a.topic - b.topic,
    );
  return {
    items: scope.valid() ? items : [],
    incomplete: incomplete || tasks.some((t) => t.status === "rejected"),
  };
}
