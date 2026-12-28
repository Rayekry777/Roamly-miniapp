import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setOwner } from "../miniprogram/config/env";
import { createOrder, pendingOrderKey } from "../miniprogram/services/order";
import { session } from "../miniprogram/utils/session";
import { openVoucherPayment } from "../miniprogram/services/payment-flow";

vi.mock("../miniprogram/services/payment-flow", () => ({
  openVoucherPayment: vi.fn().mockResolvedValue({ outcome: "CANCELLED" }),
}));

const order = {
  id: "901",
  productId: "31",
  quantity: 1,
  payAmount: 500,
  status: "PENDING_PAYMENT",
};
const success = (req: any) =>
  req.success({ statusCode: 201, data: { data: order } });
const timeout = (req: any) => req.fail({ errMsg: "request:fail timeout" });
const conflict = (code: string) => (req: any) =>
  req.success({ statusCode: 409, data: { code, message: code } });
const request = vi.fn(success);
const key = (index: number) =>
  request.mock.calls[index]![0].header["Idempotency-Key"];

beforeEach(() => {
  const storage = new Map<string, string>();
  request.mockReset();
  vi.clearAllMocks();
  vi.stubGlobal("wx", {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    getStorageSync: (name: string) => storage.get(name) ?? "",
    setStorageSync: (name: string, value: string) => storage.set(name, value),
    removeStorageSync: (name: string) => storage.delete(name),
    request,
    redirectTo: vi.fn(),
    navigateTo: vi.fn(),
  });
  session.setToken("token-7");
  setOwner("7");
});
afterEach(() => vi.unstubAllGlobals());

it("超时、订单处理中、响应缺订单号均复用原键，拿到订单后允许再次购买", async () => {
  request
    .mockImplementationOnce(timeout)
    .mockImplementationOnce(conflict("ORDER_REQUEST_BUSY"))
    .mockImplementationOnce((req) =>
      req.success({ statusCode: 201, data: { data: {} } }),
    );
  for (let i = 0; i < 3; i++) {
    await expect(createOrder("31")).rejects.toThrow();
    expect(pendingOrderKey("31", 1)).toBe(key(0));
  }
  await createOrder("31");
  expect(key(0)).toMatch(/^miniapp-[A-Za-z0-9.-]+$/);
  expect([key(1), key(2), key(3)]).toEqual([key(0), key(0), key(0)]);
  expect(pendingOrderKey("31", 1)).toBe("");
  await createOrder("31");
  expect(key(4)).not.toBe(key(0));
});

it("不同商品、数量及用户独立，原用户回来仍可恢复原提交", async () => {
  request.mockImplementationOnce(timeout);
  await expect(createOrder("31")).rejects.toThrow();
  await createOrder("31", 2);
  await createOrder("32");
  session.setToken("token-8");
  setOwner("8");
  await createOrder("31");
  session.setToken("token-7");
  setOwner("7");
  await createOrder("31");
  expect(new Set([key(0), key(1), key(2), key(3)]).size).toBe(4);
  expect(key(4)).toBe(key(0));
});

it("同一个账号在单体和微服务间切换，分别恢复各自的提交", async () => {
  const submit = async (backend: string) => {
    wx.setStorageSync("roamly.dev.environment", backend);
    vi.resetModules();
    const env = await import("../miniprogram/config/env");
    const auth = await import("../miniprogram/utils/session");
    const orders = await import("../miniprogram/services/order");
    auth.session.setToken("test");
    env.setOwner("7");
    return orders.createOrder("31");
  };
  request.mockImplementationOnce(timeout).mockImplementationOnce(timeout);
  await expect(submit("cloud")).rejects.toThrow();
  await expect(submit("mono")).rejects.toThrow();
  await submit("mono");
  await submit("cloud");
  expect(request.mock.calls[0]![0].url).toContain("/api/v1/");
  expect(request.mock.calls[1]![0].url).toContain("127.0.0.1:8081/v1/");
  expect(key(0)).not.toBe(key(1));
  expect(key(2)).toBe(key(1));
  expect(key(3)).toBe(key(0));
});

it("明确拒绝后重新购买使用新键，无法持久化时不发起请求", async () => {
  request.mockImplementationOnce(conflict("VOUCHER_OUT_OF_STOCK"));
  await expect(createOrder("31")).rejects.toThrow("VOUCHER_OUT_OF_STOCK");
  await createOrder("31");
  expect(key(1)).not.toBe(key(0));
  wx.setStorageSync = () => {
    throw new Error("full");
  };
  await expect(createOrder("31")).rejects.toThrow("无法保存下单信息");
  expect(request).toHaveBeenCalledTimes(2);
});

it("商品弹窗超时后，确认页重试沿用请求头，不需重新查询库存，也不会重复支付", async () => {
  const register = vi.fn();
  vi.stubGlobal("Page", register);
  await import("../miniprogram/package-voucher/pages/product/index");
  await import("../miniprogram/package-order/pages/confirm/index");
  const [sheet, page] = register.mock.calls.map(([p]) => {
    p.setData = (patch: object) => Object.assign(p.data, patch);
    p.productId = "31";
    p.data.confirmation = { quantity: 1, payAmount: 500 };
    return p;
  });
  sheet.data.confirmOpen = true;
  request.mockImplementationOnce(timeout);
  await Promise.all([sheet.submitConfirmation(), sheet.submitConfirmation()]);
  expect(sheet.data.pendingOrder).toBe(key(0));
  expect(request).toHaveBeenCalledTimes(1);
  request.mockImplementationOnce(timeout);
  await page.submit();
  expect(page.data.pendingOrder).toBe(key(0));
  expect(request).toHaveBeenCalledTimes(2);
  await page.submit();
  await page.submit();
  expect(request).toHaveBeenCalledTimes(3);
  expect([key(1), key(2)]).toEqual([key(0), key(0)]);
  expect(page.data.createdOrderId).toBe("901");
  expect(openVoucherPayment).toHaveBeenCalledTimes(1);
  await sheet.submitConfirmation();
  expect(request).toHaveBeenCalledTimes(3);
  expect(sheet.data.confirmError).toContain("原提交状态已变化");
});
