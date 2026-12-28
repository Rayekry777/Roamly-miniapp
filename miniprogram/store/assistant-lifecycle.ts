// 只传递清理信号，身份模块无需依赖聊天或请求实现。
let cleanup: (() => void) | undefined;
const changed = new Set<string>();
let listDirty = false;
export function onAssistantReset(fn: () => void) {
  cleanup = fn;
}
export function resetAssistant() {
  publishAssistantStatus("");
  changed.clear();
  listDirty = false;
  cleanup?.();
}
export function markOrderChanged(id: string) {
  changed.add(id);
  listDirty = true;
}
export function takeOrderChange(id?: string): boolean {
  if (id) return changed.delete(id);
  const dirty = listDirty;
  listDirty = false;
  return dirty;
}

// 页面可以反复挂载，轮次状态只由全局助手发布。
type Indicator = "" | "查询中" | "有新结果" | "部分结果可查看" | "待同步";
let indicator: Indicator = "";
const observers = new Set<(value: Indicator) => void>();
let foreground = true;
let visibility: ((value: boolean) => void) | undefined;
export function onAssistantVisibility(callback: (value: boolean) => void) {
  visibility = callback;
}
export function setAssistantForeground(value: boolean) {
  foreground = value;
  visibility?.(value);
}
export const assistantForeground = () => foreground;
export function publishAssistantStatus(value: Indicator) {
  if (indicator === value) return;
  indicator = value;
  observers.forEach((fn) => fn(value));
}
export function observeAssistantStatus(cb: (value: Indicator) => void) {
  observers.add(cb);
  cb(indicator);
  return () => observers.delete(cb);
}
