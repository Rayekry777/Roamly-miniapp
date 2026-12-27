/** 将服务器的单声道 16 kHz PCM 转为可供微信播放器读取的 WAV。 */
export function wav(parts: ArrayBuffer[]) {
  const size = parts.reduce((n, b) => n + b.byteLength, 0);
  const out = new ArrayBuffer(44 + size);
  const view = new DataView(out);
  const tag = (offset: number, type: string) =>
    [...type].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  view.setUint32(4, 36 + size, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, size, true);
  let offset = 44;
  for (const p of parts) {
    new Uint8Array(out, offset, p.byteLength).set(new Uint8Array(p));
    offset += p.byteLength;
  }
  return out;
}
