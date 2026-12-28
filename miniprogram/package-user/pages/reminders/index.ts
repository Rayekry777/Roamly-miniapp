import {
  audience,
  collectReminders,
  dismiss,
  topics,
  type Reminder,
} from "../../../services/reminders";
import { requireLogin } from "../../../utils/navigation";
import { activeBackend } from "../../../config/env";
import { request } from "../../../utils/request";

const ids = ["PAY", "VOUCHER", "ORDER", "REFUND", "SUPPORT"];
const path = "/v1/users/me/subscriptions";
interface Option {
  topic: string;
  template: string;
  enabled: boolean;
  state: string;
}
const statusText: Record<string, string> = {
  NONE: "尚未订阅",
  WAITING: "已申请一次，等待业务触发",
  SENDING: "正在发送",
  SENT: "微信已受理，可再次订阅",
  UNKNOWN: "上次发送结果未知，请查看微信",
  FAILED: "上次发送失败，可重新订阅",
  REJECT: "你已拒绝订阅",
  REVOKED: "已停止本次提醒",
  BAN: "微信订阅权限已关闭",
  FILTER: "微信未提供此模板",
};
function display(rows: Option[]) {
  return ids.map((topic) => {
    const row = rows.find((r) => r.topic === topic);
    return {
      topic,
      template: row?.template || "",
      enabled: !!row?.enabled,
      state: row?.state || "NONE",
      label: row?.enabled
        ? statusText[row.state] || "请刷新订阅状态"
        : "该主题暂未开放",
    };
  });
}
Page({
  data: {
    items: [] as Reminder[],
    loading: false,
    incomplete: false,
    topics,
    channels: display([]),
    checking: true,
    saving: false,
    problem: "",
    supported: true,
    landingMessage: "",
    selected: 0,
    descriptions: [
      "按订单的支付截止时间，提前 5 分钟提示，付款需本人完成。",
      "在券有效期结束前 24 小时提示，已核销或退款中的券不提醒。",
      "支付完成或订单取消后，提示查看本人订单状态。",
      "退款进度更新后，提示查看本笔退款详情，不展示审核备注。",
      "平台客服公开回复后，提示进入工单查看，不包含消息正文。",
    ],
  },
  generation: 0,
  scope: undefined as ReturnType<typeof audience> | undefined,
  timer: undefined as ReturnType<typeof setInterval> | undefined,
  entry: undefined as { source: string; notice: string } | undefined,
  onLoad(options: Record<string, string | undefined>) {
    if (options.notice)
      this.entry = { source: options.source || "", notice: options.notice };
  },
  async openNotice(scope: ReturnType<typeof audience>) {
    if (!this.entry) return;
    const { source, notice } = this.entry;
    if (activeBackend() !== source) {
      this.setData({
        landingMessage: "提醒来自另一个环境，请切换到原环境后再打开。",
      });
      return;
    }
    if (!/^[a-f0-9]{32}$/.test(notice)) {
      this.setData({ landingMessage: "提醒链接无效。" });
      return;
    }
    try {
      const res = await request<string>(path + "/open", {
        method: "POST",
        data: { notice },
        dedupe: false,
        showError: false,
      });
      if (!scope.valid() || this.scope !== scope || source !== activeBackend())
        return;
      if (
        !res.data ||
        !/^\/(package-order\/pages\/(detail|refund-detail)\/index\?id=\d+|package-voucher\/pages\/wallet\/index|package-user\/pages\/customer-service\/detail\?id=\d+)$/.test(
          res.data,
        )
      )
        throw Error();
      this.entry = undefined;
      wx.navigateTo({
        url: res.data,
        fail: () =>
          this.setData({
            landingMessage: "页面打开失败，请从下方查看业务动态。",
          }),
      });
    } catch {
      if (scope.valid() && this.scope === scope)
        this.setData({
          landingMessage: "提醒已过期、账号不匹配或暂时无法核实。",
        });
    }
  },
  onShow() {
    if (!requireLogin()) return;
    this.setData({ landingMessage: "" });
    void this.refresh();
    this.timer = setInterval(() => {
      if (!this.data.loading) void this.refresh();
    }, 60000);
  },
  onHide() {
    this.stop();
  },
  onUnload() {
    this.stop();
  },
  stop() {
    this.generation++;
    this.scope = undefined;
    if (this.timer) clearInterval(this.timer);
    this.setData({
      items: [],
      channels: display([]),
      saving: false,
      checking: true,
      problem: "",
    });
  },
  async loadChannels(version: number, scope: ReturnType<typeof audience>) {
    try {
      const res = await request<Option[]>(path, {
        showError: false,
        dedupe: false,
      });
      if (version === this.generation && scope.valid() && !this.data.saving)
        this.setData({
          channels: display(res.data ?? []),
          supported: !!res.data?.length,
          checking: false,
          problem: "",
        });
    } catch {
      if (version === this.generation && scope.valid())
        this.setData({
          channels: display([]),
          checking: false,
          problem: "未能获取订阅配置，请刷新重试。",
        });
    }
  },
  subscribe() {
    const row = this.data.channels[this.data.selected],
      scope = this.scope;
    if (
      !scope?.valid() ||
      !row?.enabled ||
      !row.template ||
      this.data.saving ||
      row.state === "SENDING"
    )
      return;
    if (row.state === "WAITING") {
      wx.showModal({
        title: "停止本次提醒？",
        content: "本次等待中的提醒将撤销，站内提醒照常显示。",
        success: (resp) => {
          if (resp.confirm && scope.valid() && this.scope === scope)
            void this.saveChoice(row, "revoke", scope);
        },
      });
      return;
    }
    if (!wx.canIUse("requestSubscribeMessage")) {
      this.setData({
        problem: "当前环境不支持订阅，请使用最新版微信真机打开。",
      });
      return;
    }
    this.setData({ saving: true, problem: "" });
    wx.requestSubscribeMessage({
      tmplIds: [row.template],
      success: (res) => {
        if (!scope.valid() || this.scope !== scope) return;
        const result = String(res[row.template]);
        if (["accept", "reject", "ban", "filter"].includes(result))
          void this.saveChoice(row, result, scope);
        else
          this.setData({
            saving: false,
            problem: "微信未返回明确的授权结果，请重试。",
          });
      },
      fail: (e) => {
        if (scope.valid() && this.scope === scope)
          this.setData({
            saving: false,
            problem:
              e.errCode === 20004
                ? "请在微信设置中允许接收订阅消息。"
                : "微信授权未完成（" + e.errCode + "），请使用真机重试。",
          });
      },
    });
  },
  async saveChoice(
    row: Option,
    result: string,
    scope: ReturnType<typeof audience>,
  ) {
    if (!scope.valid() || this.scope !== scope) return;
    this.setData({ saving: true, problem: "" });
    try {
      const res = await request<Option[]>(path, {
        method: "POST",
        data: { topic: row.topic, template: row.template, result },
        dedupe: false,
        showError: false,
      });
      if (scope.valid() && this.scope === scope)
        this.setData({ channels: display(res.data ?? []) });
    } catch {
      if (scope.valid() && this.scope === scope)
        this.setData({ problem: "未能确认保存结果，请刷新核对状态。" });
    } finally {
      if (scope.valid() && this.scope === scope)
        this.setData({ saving: false });
    }
  },
  async refresh() {
    if (this.data.saving) return;
    const scope = audience(),
      version = ++this.generation;
    this.scope = scope;
    void this.openNotice(scope);
    void this.loadChannels(version, scope);
    this.setData({ loading: true });
    try {
      const result = await collectReminders(scope);
      if (version === this.generation && scope.valid()) this.setData(result);
    } catch {
      if (version === this.generation)
        this.setData({ items: [], incomplete: true });
    } finally {
      if (version === this.generation) this.setData({ loading: false });
    }
  },
  choose(e: WechatMiniprogram.TouchEvent) {
    this.setData({ selected: Number(e.currentTarget.dataset.index) });
  },
  act(e: WechatMiniprogram.TouchEvent) {
    const item = this.data.items.find(
      (x) => x.key === e.currentTarget.dataset.key,
    );
    if (
      !item ||
      !this.scope?.valid() ||
      (item.until && item.until <= Date.now())
    ) {
      void this.refresh();
      return;
    }
    if (e.currentTarget.dataset.action === "dismiss") {
      dismiss(item);
      this.setData({
        items: this.data.items.filter((x) => x.key !== item.key),
      });
    } else wx.navigateTo({ url: item.url });
  },
});
