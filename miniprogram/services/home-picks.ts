import { loadShopPage } from "./shop";
import { request } from "../utils/request";
import { session } from "../utils/session";
import { voiceEntryEnabled } from "../config/env";

export interface Pick {
  shopId: string;
  name: string;
  category?: string;
  cover?: string;
  reason: string;
  score?: number;
  avgPriceCents?: number;
  voucherTitle?: string;
  voucherPriceCents?: number;
}
interface Response {
  cityCode: string;
  mode: "CITY" | "PERSONALIZED";
  items: Pick[];
}

export function presentPicks(rows: Pick[]) {
  const seen = new Set<string>();
  return rows
    .filter((row) => {
      if (!row?.shopId || !row.name || seen.has(row.shopId)) return false;
      seen.add(row.shopId);
      return true;
    })
    .slice(0, 2)
    .map((row) => ({
      ...row,
      rating: row.score && row.score > 0 ? row.score.toFixed(1) : "",
      price:
        row.avgPriceCents && row.avgPriceCents > 0
          ? "人均 ¥" + row.avgPriceCents / 100
          : "",
    }));
}

// 游客与旧服务使用公开同城数据，不在首页创建会话或调用推理。
export async function loadPicks(cityCode: string) {
  if (session.getToken() && voiceEntryEnabled()) {
    try {
      const result = await request<Response>("/v1/voice/home-picks", {
        data: { cityCode },
        auth: "optional",
        showError: false,
        dedupe: false,
        timeout: 2600,
      });
      if (result.data?.cityCode === cityCode) {
        const items = presentPicks(result.data.items);
        if (items.length)
          return { items, personalized: result.data.mode === "PERSONALIZED" };
      }
    } catch {
      /* 可选服务不可用时继续加载公开门店 */
    }
  }
  const page = await loadShopPage({
    cityCode,
    sort: "POPULAR",
    page: 1,
    size: 4,
  });
  return {
    personalized: false,
    items: presentPicks(
      page.items.map((shop) => ({
        shopId: shop.id,
        name: shop.name,
        cover: shop.cover,
        category: shop.typeName,
        avgPriceCents: shop.avgPrice
          ? Math.round(shop.avgPrice * 100)
          : undefined,
        score: shop.score,
        reason: shop.area || shop.typeName || "本城人气店",
      })),
    ),
  };
}
