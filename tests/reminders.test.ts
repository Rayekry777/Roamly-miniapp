import { describe, it, expect } from "vitest";
import {
  orderReminder,
  voucherReminder,
  refundReminder,
} from "../miniprogram/services/reminders";
import type {
  VoucherOrderResponse,
  UserVoucherResponse,
  VoucherRefundResponse,
} from "../miniprogram/types";
const now = Date.parse("2026-12-28T10:00:00+08:00");
describe("本人业务提醒", () => {
  it("在实际支付截止时间前五分钟内才显示", () => {
    const o = {
      id: "1",
      status: "PENDING_PAYMENT",
      paymentExpireTime: "2026-12-28 10:04:00",
    } as VoucherOrderResponse;
    expect(orderReminder(o, now)?.topic).toBe(0);
    expect(orderReminder(o, now - 120000)).toBeUndefined();
    expect(orderReminder(o, now + 240000)).toBeUndefined();
    expect(orderReminder({ ...o, status: "PAID" }, now)).toBeUndefined();
  });
  it("跳过已使用、未生效和退款中的券", () => {
    const v = {
      id: "2",
      status: "UNUSED",
      expireTime: "2026-12-29T09:59:00",
    } as UserVoucherResponse;
    expect(voucherReminder(v, now)?.title).toContain("24");
    expect(
      voucherReminder({ ...v, validFrom: v.expireTime }, now),
    ).toBeUndefined();
    expect(voucherReminder({ ...v, status: "USED" }, now)).toBeUndefined();
    expect(voucherReminder({ ...v, status: "REFUNDING" }, now)).toBeUndefined();
  });
  it("审核通过不能推断退款成功，提示不展示内部备注", () => {
    const r = {
      id: "3",
      decisionStatus: "APPROVED",
      processedTime: "2026-12-28T09:00:00",
      reviewNote: "internal",
    } as VoucherRefundResponse;
    expect(refundReminder(r, now)?.title).not.toContain("成功");
    expect(
      refundReminder({ ...r, executionStatus: "SUCCESS" }, now)?.title,
    ).toContain("本笔退款已成功");
    expect(JSON.stringify(refundReminder(r, now))).not.toContain("internal");
  });
});
