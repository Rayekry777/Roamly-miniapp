// 只传递清理信号，身份模块无需依赖聊天或请求实现。
let cleanup: (() => void) | undefined;
const changed = new Set<string>();
let listDirty = false;
export function onAssistantReset(fn: () => void) {
  cleanup = fn;
}
export function resetAssistant() {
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
