// 仅在内存记录最近一次交互的耗时，不记录问题、录音、令牌和位置。
let latest = "尚无记录";
let current = "",
  started = 0;
let values: Record<string, number> = {};
export function startTiming(id: string) {
  latest = "正在请求";
  current = id;
  started = Date.now();
  values = {};
}
export function markTiming(id: string, step: string) {
  if (current === id && values[step] === undefined)
    values[step] = Date.now() - started;
}
export const timings = () =>
  Object.keys(values).map((label) => ({ label, ms: values[label] }));
export function finishTiming(id: string, mode?: string) {
  if (id !== current) return;
  markTiming(id, "确认结果");
  latest =
    mode === "AI"
      ? "AI 推荐"
      : mode === "BASIC"
        ? "基础查询 · AI 未参与本次回答"
        : "状态未知";
}
export const latestMode = () => latest;
