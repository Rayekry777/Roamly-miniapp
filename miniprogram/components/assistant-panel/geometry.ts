// 统一使用窗口的逻辑像素。部分安卓设备已经在键盘弹出时缩小了窗口。
export function panelGeometry(
  windowHeight: number,
  windowWidth: number,
  statusBar: number,
  capsuleRight: number,
  capsuleBottom: number,
  keyboard: number,
  expanded: boolean,
  dragHeight = 0,
) {
  const scale = windowWidth / 750;
  // 半屏至少容纳工具栏、单行快捷操作、编辑器及一段可滚动的正文。
  const half = Math.round(
    Math.min(windowHeight * 0.8, Math.max(windowHeight * 0.55, 610 * scale)),
  );
  const height = Math.round(
    keyboard || (expanded && !dragHeight) ? windowHeight : dragHeight || half,
  );
  const top = windowHeight - height;
  const inset = Math.max(0, statusBar - top);
  const capsule = top < capsuleBottom + 4 ? capsuleRight : 12;
  const compact = height - keyboard - inset < 600 * scale;
  return { half, height, inset, capsule, compact };
}
