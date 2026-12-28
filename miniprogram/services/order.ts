import * as orderApi from "../api/order";
import { personalKey } from "../config/env";
import { ApiError } from "../utils/request";
import type {
  PageResult,
  VoucherOrder,
  VoucherOrderDetail,
  VoucherOrderConfirmation,
  VoucherOrderConfirmationResponse,
  VoucherOrderResponse,
  VoucherOrderStatusFilter,
  VoucherProductType,
  VoucherPaymentResponse,
  UserVoucher,
} from "../types";
import { formatAmount } from "./voucher-product";
import { normalizeVoucherProduct } from "./voucher-product";
import { adaptShopSummary } from "./post-card";
import { imageUrl } from "../utils/media";

// 只保存尚未拿到明确结果的提交。两个下单入口、页面重开后都能继续同一次请求。
function pendingOrderSlot(productId: string, quantity: number) {
  return personalKey(`roamly_pending_order_v1_${productId}_${quantity}`);
}

export function pendingOrderKey(productId: string, quantity: number): string {
  return wx.getStorageSync(pendingOrderSlot(productId, quantity)) || "";
}

function finishSubmission(slot: string, key: string) {
  try {
    // 迟到的响应不能清除下一次购买的键。
    if (wx.getStorageSync(slot) === key) wx.removeStorageSync(slot);
  } catch {
    // 已经拿到订单，不能因为清理缓存失败而提示建单失败。
  }
}

export async function createOrder(
  productId: string,
  quantity = 1,
  retryKey = "",
): Promise<VoucherOrder> {
  const slot = pendingOrderSlot(productId, quantity);
  let key: string = wx.getStorageSync(slot);
  // 另一页面已完成、切换账号或本地记录被清除时，旧的“重试”不能变成新订单。
  if (retryKey && key !== retryKey) {
    throw new Error("原提交状态已变化，请先到“我的订单”查看");
  }
  if (!key) {
    key = `miniapp-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    try {
      wx.setStorageSync(slot, key);
    } catch {
      throw new Error("无法保存下单信息，请检查本地存储后重试");
    }
  }
  try {
    const result = await orderApi.createVoucherOrder(
      productId,
      { quantity },
      key,
    );
    if (!result.data?.id) throw new Error("订单创建结果缺少订单号");
    const order = normalizeOrder(result.data);
    finishSubmission(slot, key);
    return order;
  } catch (error) {
    // 超时、服务异常、ORDER_REQUEST_BUSY 等都可能已有订单，保留原键。
    if (
      error instanceof ApiError &&
      [
        "VOUCHER_PRODUCT_NOT_FOUND",
        "VOUCHER_PRODUCT_NOT_AVAILABLE",
        "VOUCHER_PURCHASE_LIMIT_REACHED",
        "VOUCHER_OUT_OF_STOCK",
        "VOUCHER_PRICE_CHANGED",
        "ORDER_AMOUNT_INVALID",
        "ORDER_IDEMPOTENCY_CONFLICT",
      ].includes(error.code)
    ) {
      finishSubmission(slot, key);
    }
    throw error;
  }
}

export async function confirmOrder(
  productId: string,
  quantity: number,
): Promise<VoucherOrderConfirmation> {
  const result = await orderApi.confirmVoucherOrder(String(productId), {
    quantity,
  });
  if (!result.data) throw new Error("订单确认响应格式异常，请稍后重试");
  return normalizeConfirmation(result.data);
}

function normalizeConfirmation(
  value: VoucherOrderConfirmationResponse,
): VoucherOrderConfirmation {
  const totalAmount = Number(value.totalAmount) || 0;
  const payAmount = Number(value.payAmount) || 0;
  return {
    ...value,
    productId: String(value.productId),
    shopId: String(value.shopId),
    unitAmount: Number(value.unitAmount) || 0,
    quantity: Number(value.quantity) || 1,
    minQuantity: Number(value.minQuantity) || 1,
    maxQuantity: Number(value.maxQuantity) || 1,
    totalAmount,
    payAmount,
    merchantSubsidyAmount: Number(value.merchantSubsidyAmount) || 0,
    platformDiscountAmount: Number(value.platformDiscountAmount) || 0,
    merchantSubsidyAmountText: formatAmount(value.merchantSubsidyAmount || 0),
    platformDiscountAmountText: formatAmount(value.platformDiscountAmount || 0),
    promotionAmountText: formatAmount(
      (value.merchantSubsidyAmount || 0) + (value.platformDiscountAmount || 0),
    ),
    hasPromotion:
      (value.merchantSubsidyAmount || 0) + (value.platformDiscountAmount || 0) >
      0,
    availableStock: Number(value.availableStock) || 0,
    unitAmountText: formatAmount(value.unitAmount),
    totalAmountText: formatAmount(totalAmount),
    payAmountText: formatAmount(payAmount),
  };
}

export async function loadMyOrders(
  query: {
    page?: number;
    size?: number;
    status?: VoucherOrderStatusFilter;
    productType?: VoucherProductType;
  } = {},
): Promise<PageResult<VoucherOrder>> {
  const result = await orderApi.listMyOrders(query);
  if (!result.data || !Array.isArray(result.data.items)) {
    throw new Error("订单列表响应格式异常，请稍后重试");
  }
  return {
    items: result.data.items.map(normalizeOrder),
    page: toPositiveNumber(result.data.page, 1),
    size: toPositiveNumber(result.data.size, 10),
    total: toNonNegativeNumber(result.data.total),
  };
}

export async function loadMyOrder(
  orderId: string,
): Promise<VoucherOrderDetail> {
  const result = await orderApi.getMyOrder(String(orderId));
  if (!result.data?.order || !result.data.product || !result.data.shop) {
    throw new Error("订单详情响应格式异常，请稍后重试");
  }
  return {
    order: normalizeOrder(result.data.order),
    product: normalizeVoucherProduct(result.data.product),
    shop: adaptShopSummary(result.data.shop),
    serverTime: result.data.serverTime || new Date().toISOString(),
    paymentExpireTime:
      result.data.paymentExpireTime || result.data.order.paymentExpireTime,
    paymentStatus: result.data.paymentStatus,
    vouchers: (result.data.vouchers || []).map((voucher) => ({
      ...voucher,
      id: String(voucher.id),
      orderId: String(voucher.orderId),
      productId: String(voucher.productId),
      statusText:
        voucher.status === "UNUSED"
          ? "待使用"
          : voucher.status === "PARTIALLY_USED"
            ? "部分使用"
            : voucher.status === "USED"
              ? "已使用"
              : voucher.status === "EXPIRED"
                ? "已过期"
                : voucher.status === "REFUNDING"
                  ? "退款中"
                  : "已退款",
      usageRules: voucher.usageRules || "",
    })) as UserVoucher[],
  };
}

export async function payOrder(
  orderId: string,
  scenario?: "MOCK_SUCCESS" | "MOCK_FAILURE",
) {
  const key = `payment-${orderId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const result = await orderApi.payMyOrder(
    orderId,
    scenario ? { scenario } : {},
    key,
  );
  if (!result.data) throw new Error("支付响应格式异常，请稍后重试");
  return result.data as VoucherPaymentResponse;
}

export async function prepareOrderPayment(
  orderId: string,
): Promise<VoucherPaymentResponse> {
  const result = await orderApi.prepareMyOrderPayment(orderId);
  if (!result.data) throw new Error("支付能力响应格式异常，请稍后重试");
  return result.data;
}

export async function cancelOrder(orderId: string): Promise<void> {
  await orderApi.cancelMyOrder(String(orderId));
}

export function normalizeOrder(value: VoucherOrderResponse): VoucherOrder {
  return {
    ...value,
    id: String(value.id),
    orderNo: String(value.orderNo || value.id),
    shopId: String(value.shopId),
    productId: String(value.productId),
    unitAmount: Number(value.unitAmount) || 0,
    totalAmount: Number(value.totalAmount) || 0,
    payAmount: Number(value.payAmount) || 0,
    unitAmountText: formatAmount(value.unitAmount),
    totalAmountText: formatAmount(value.totalAmount),
    payAmountText: formatAmount(value.payAmount),
    productCover: value.productCover ? imageUrl(value.productCover) : undefined,
    productType: value.productType,
    productTypeLabel: value.productTypeLabel,
    statusText: orderStatusText(value.status),
  };
}

export function orderStatusText(status: VoucherOrder["status"]): string {
  return (
    {
      PENDING_PAYMENT: "待支付",
      PAID: "已支付",
      CANCELED: "已取消",
      REFUNDING: "退款中",
      REFUNDED: "已退款",
    }[status] || "订单处理中"
  );
}

function toPositiveNumber(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function toNonNegativeNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}
