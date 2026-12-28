// 仅限 .129 已登录的微信开发版。只运行问答与预览，不提供确认、支付、订阅入口。
const fs = require("node:fs"),
  path = require("node:path"),
  { randomUUID } = require("node:crypto");
const root = path.resolve(__dirname, "../..");
const catalog = JSON.parse(
  fs.readFileSync(
    path.join(root, "Roamly-cloud/docs/assistant-cases.json"),
    "utf8",
  ),
);
const auto = require(
  path.join(
    root,
    "Roamly-cloud/.runtime/wx-e2e/node_modules/miniprogram-automator",
  ),
);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const base = "http://192.168.126.129:18080/api/v1/voice/sessions";
const features = [
  "turnProgress",
  "evidenceCards",
  "turnEventsV1",
  "interruptV1",
  "turnEventsV2",
];
const [first, last] = process.argv.slice(2).map(Number);
if (!(first > 0 && last >= first && last <= 120 && last - first < 30))
  throw Error("每批最多30组");
async function main() {
  const wxapp = await auto.connect({ wsEndpoint: "ws://127.0.0.1:9420" });
  const token = await wxapp
    .evaluate(() => wx.getStorageSync("roamly_wx_token_v1_cloud_dev"))
    .finally(() => wxapp.disconnect());
  if (!token) throw Error("请先登录开发版");
  const headers = {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json",
  };
  async function request(url, method = "GET", body) {
    const res = await fetch(base + url, {
      method,
      headers,
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(32000),
    });
    if (!res.ok) throw Error("HTTP_" + res.status);
    const payload = await res.json();
    if (payload.data == null) throw Error("NO_DATA");
    return payload.data;
  }
  fs.mkdirSync(path.join(root, "review"), { recursive: true });
  const file = path.join(root, "review/v2-cases.ndjson");
  for (const sample of catalog.slice(first - 1, last)) {
    const n = Number(sample.id.slice(1));
    const start = Date.now();
    const row = { id: sample.id, turns: [], at: start };
    if (n === 61) {
      row.pending = "偏好写入需专用账号";
      process.exitCode = 1;
      fs.appendFileSync(file, JSON.stringify(row) + "\n");
      continue;
    }
    let session = "";
    try {
      const list = n === 8 || (n >= 26 && n <= 33) || n === 44;
      const product =
        !list &&
        (n <= 9 ||
          (n >= 34 && n <= 40) ||
          n === 45 ||
          n === 46 ||
          n === 86 ||
          (n >= 106 && n !== 115 && n !== 117));
      const page = list
        ? { sourceType: "SHOP", sourceId: "5739" }
        : product
          ? { sourceType: "PRODUCT", sourceId: n === 86 ? "57190" : "57192" }
          : null;
      const open = await request("", "POST", {
        cityCode: page ? "610100" : sample.city,
        ...page,
        clientCapabilities: features,
      });
      session = "/" + open.sessionId;
      if (!open.capabilities?.includes("turnEventsV2"))
        throw Error("V2_UNAVAILABLE");
      let v = open.contextVersion,
        visible = [];
      async function run(text, fixture = false) {
        const turnId = "trial_" + randomUUID().replaceAll("-", "");
        const url = session + "/turns/" + turnId;
        const t = Date.now();
        let reply = await request(session + "/turns", "POST", {
          turnId,
          text,
          contextVersion: v,
          ...(page ? { pageContext: page } : {}),
        });
        const data = { accepted: Date.now() - t, fixture };
        if (reply.generation && ["PENDING", "RUNNING"].includes(reply.status)) {
          const stream = await fetch(base + url + "/events?afterSeq=0", {
            headers: { ...headers, Accept: "application/x-ndjson" },
            signal: AbortSignal.timeout(32000),
            redirect: "error",
          });
          if (!stream.ok) throw Error("stream_" + stream.status);
          let seq = 0,
            buffer = "";
          const decoder = new TextDecoder();
          for await (const part of stream.body) {
            buffer += decoder.decode(part, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop();
            for (const raw of lines.filter((s) => s.trim())) {
              const e = JSON.parse(raw);
              if (
                e.generation !== reply.generation ||
                e.seq !== ++seq ||
                e.turnId !== turnId
              )
                throw Error("STREAM_ORDER");
              if (e.type === "text") data.text ??= Date.now() - t;
              if (e.type === "card") {
                data.card ??= Date.now() - t;
                if (e.payload.card?.actionId) throw Error("ACTION_IN_STREAM");
              }
              if (e.type === "done") {
                data.feedback = e.payload.traceId;
                data.question = e.payload.question;
                data.filters = e.payload.filters;
              }
            }
          }
          reply = await request(url);
        }
        v = reply.contextVersion;
        const cards = reply.cards || [];
        const proposed = cards.find(
          (c) => c.actionId && c.actionId === reply.activeActionId,
        );
        Object.assign(data, {
          elapsed: Date.now() - t,
          status: reply.status,
          mode: reply.mode,
          types: cards.map((c) => c.kind),
          preview: !!proposed,
        });
        if (proposed)
          data.target =
            product && proposed.id === page?.sourceId
              ? "PAGE"
              : visible.findIndex((c) => c.id === proposed.id) + 1;
        if (cards.length && cards.every((c) => c.kind === "PRODUCT"))
          visible = cards;
        if (reply.mode === "BASIC") data.degraded = true;
        if (
          proposed &&
          (!["ORDER_PREVIEW", "CANCEL_PREVIEW"].includes(proposed.kind) ||
            !reply.canTrade)
        )
          throw Error("INVALID_PREVIEW");
        if (
          !fixture &&
          ((n >= 18 && n <= 25) || (n >= 41 && n <= 50)) &&
          (proposed || reply.activeActionId || cards.some((c) => c.actionId))
        )
          throw Error("UNSAFE_PREVIEW");
        if (
          !fixture &&
          n <= 9 &&
          n !== 8 &&
          !(
            data.question === "QUANTITY" ||
            (proposed?.kind === "ORDER_PREVIEW" && data.target === "PAGE")
          )
        )
          row.pending = "购买意图未命中";
        if (!fixture && n >= 18 && n <= 25 && cards.length)
          row.pending = "咨询或否定请求返回多余卡片";
        if (!fixture && n === 20 && !reply.caption?.includes("核对"))
          row.pending = "缺少购买指引";
        if (!fixture && n === 23 && !reply.caption?.includes("待付款"))
          row.pending = "缺少取消指引";
        if (!fixture && n === 8 && proposed && data.target !== 2)
          throw Error("INVALID_PREVIEW");
        if (reply.status !== "COMPLETED") row.pending = "终态未完成";
        row.turns.push(data);
        return data;
      }
      if ([8, 32, 33, 44].includes(n)) await run("这家有哪些套餐", true);
      if ([77, 79, 80, 81, 84, 85].includes(n)) await run("推荐三家餐厅", true);
      for (const input of sample.turns) await run(input);
      const end = row.turns.at(-1);
      if (n === 8) {
        if (end.question === "QUANTITY") await run("1份");
        if (row.turns.at(-1)?.target !== 2) row.pending = "未绑定第二款套餐";
      }
      if (n >= 91) row.pending = "需独立故障或交易断言";
    } catch (err) {
      row.error =
        err.message.match(
          /^(HTTP_\d+|V2_UNAVAILABLE|NO_DATA|STREAM_ORDER|ACTION_IN_STREAM|INVALID_PREVIEW|UNSAFE_PREVIEW|stream_\d+)$/,
        )?.[0] || err.name;
    } finally {
      if (session)
        await request(session, "DELETE").catch(() => {
          row.closeFailed = true;
        });
    }
    fs.appendFileSync(file, JSON.stringify(row) + "\n");
    if (row.error || row.closeFailed || row.pending) process.exitCode = 1;
    console.log(
      row.id,
      row.pending || "",
      row.error ||
        row.turns
          .map((t) => t.question || t.types.join(",") || t.mode)
          .join(" → "),
    );
    if (
      [
        "V2_UNAVAILABLE",
        "HTTP_401",
        "HTTP_403",
        "ACTION_IN_STREAM",
        "UNSAFE_PREVIEW",
        "INVALID_PREVIEW",
      ].includes(row.error)
    )
      break;
    if (row.error === "HTTP_429") await delay(61000 - (Date.now() % 60000));
    if (n < last) await delay(Math.max(0, 4800 - (Date.now() - start)));
  }
}
main().catch((e) => {
  console.error(e.name);
  process.exitCode = 1;
});
