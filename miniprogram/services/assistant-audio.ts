import { voiceSocketUrl } from "../config/env";
import { session } from "../utils/session";
import { wav } from "./assistant-pcm";
import { turnId } from "./assistant";

type Events = {
  ready: (ok: boolean) => void;
  partial: (text: string) => void;
  final: (text: string, id: string) => void;
  error: (message: string) => void;
};

let recorder: WechatMiniprogram.RecorderManager | undefined;
let owner: AudioChannel | undefined;
function manager(channel?: AudioChannel) {
  if (channel) owner = channel;
  if (!recorder) {
    recorder = wx.getRecorderManager();
    recorder.onFrameRecorded(({ frameBuffer }) => owner?.frame(frameBuffer));
    recorder.onStop(() => {
      const current = owner;
      owner = undefined;
      current?.finish();
    });
    recorder.onError(() => {
      const current = owner;
      owner = undefined;
      current?.fail("未能录音，请检查麦克风权限或输入文字");
    });
  }
  return recorder;
}

export class AudioChannel {
  private socket: WechatMiniprogram.SocketTask;
  private id = "";
  private direction: "asr" | "tts" | "" = "";
  private chunks: ArrayBuffer[] = [];
  private bytes = 0;
  private receiving = false;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private player?: WechatMiniprogram.InnerAudioContext;
  private file = "";
  constructor(
    ticket: string,
    private events: Events,
  ) {
    this.socket = wx.connectSocket({
      url: voiceSocketUrl(),
      header: {
        "X-Voice-Ticket": ticket,
        Authorization: "Bearer " + session.getToken(),
      },
      complete: () => {},
    });
    this.socket.onMessage(({ data }) => {
      if (this.closed) return;
      if (typeof data !== "string") {
        if (!this.receiving) return;
        this.bytes += data.byteLength;
        if (this.id && this.bytes <= 2048000) this.chunks.push(data);
        return;
      }
      try {
        const e = JSON.parse(data);
        if (e.type === "ready") {
          events.ready(true);
          return;
        }
        if (!this.id || this.id !== e.turnId) return;
        switch (e.type) {
          case "asr.partial":
            if (this.direction !== "asr") return;
            events.partial(e.text);
            break;
          case "asr.final": {
            if (this.direction !== "asr") return;
            clearTimeout(this.timer);
            const id = this.id;
            this.id = "";
            this.direction = "";
            if (e.text.trim()) events.final(e.text, id);
            else this.fail("没听清，请再试一次");
            break;
          }
          case "audio.start":
            if (this.direction !== "tts") return;
            this.receiving = true;
            this.chunks = [];
            this.bytes = 0;
            break;
          case "audio.end":
            if (this.direction !== "tts" || !this.receiving) return;
            clearTimeout(this.timer);
            this.direction = "";
            this.id = "";
            this.receiving = false;
            this.play();
            break;
          case "error":
            this.fail(e.text);
            break;
        }
      } catch {
        this.fail("音频暂不可用，仍可输入文字");
      }
    });
    const offline = () => {
      if (!this.closed) {
        this.close();
        events.ready(false);
      }
    };
    this.socket.onClose(offline);
    this.socket.onError(offline);
  }
  private send(type: string) {
    if (this.closed) return;
    const id = this.id;
    this.socket.send({
      data: JSON.stringify({ type, turnId: id }),
      fail: () => {
        if (this.id === id && type !== "interrupt")
          this.fail("连接已中断，请重新连接");
      },
    });
  }
  start() {
    if (this.closed || owner) {
      this.events.error("请稍候再录音");
      return;
    }
    this.stop();
    this.direction = "asr";
    this.id = turnId();
    this.send("turn.start");
    try {
      manager(this).start({
        format: "PCM",
        sampleRate: 16000,
        numberOfChannels: 1,
        frameSize: 4,
        duration: 28000,
      });
    } catch {
      owner = undefined;
      this.fail("设备录音不可用，请输入文字");
    }
  }
  frame(data: ArrayBuffer) {
    const id = this.id;
    if (!this.closed && id && this.direction === "asr")
      this.socket.send({
        data,
        fail: () => {
          if (id === this.id) this.fail("录音上传失败");
        },
      });
  }
  end() {
    if (owner === this) manager().stop();
  }
  finish() {
    if (!this.id || this.closed || this.direction !== "asr") return;
    this.send("turn.end");
    this.timer = setTimeout(() => this.fail("识别超时，可以改用文字"), 12000);
  }
  speak(id: string) {
    this.stop();
    if (this.closed) return;
    this.direction = "tts";
    this.id = id;
    this.timer = setTimeout(() => this.fail("播报超时，请查看文字"), 20000);
    this.send("speak");
  }
  private play() {
    if (!this.chunks.length) return;
    const path = wx.env.USER_DATA_PATH + "/voice-" + turnId() + ".wav";
    wx.getFileSystemManager().writeFileSync(path, wav(this.chunks));
    this.file = path;
    this.chunks = [];
    const audio = wx.createInnerAudioContext();
    this.player = audio;
    audio.onEnded(() => {
      if (this.player === audio) this.cleanup();
    });
    audio.onError(() => {
      if (this.player === audio) this.fail("播报失败，请查看文字");
    });
    audio.src = path;
    audio.play();
  }
  private cleanup() {
    this.receiving = false;
    const player = this.player;
    this.player = undefined;
    player?.destroy();
    if (this.file)
      wx.getFileSystemManager().unlink({ filePath: this.file, fail: () => {} });
    this.file = "";
    this.chunks = [];
    this.bytes = 0;
  }
  stop() {
    clearTimeout(this.timer);
    if (this.id && !this.closed) this.send("interrupt");
    this.id = "";
    this.direction = "";
    this.end();
    this.cleanup();
  }
  fail(message: string) {
    if (this.closed) return;
    this.stop();
    this.events.error(message);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.stop();
    this.socket.close({});
  }
}
