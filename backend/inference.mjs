import { fail, limit, one } from "./database.mjs";

const targets = {
  deepseek: ["https://api.deepseek.com/chat/completions", "deepseek-flash"],
  openai: ["https://api.openai.com/v1/chat/completions", "gpt-4.1-mini"],
  compatible: [null, null],
};
const maxOutput = { chat: 2400, outline: 6000, days: 8000 };
function positive(value) {
  if (!Number.isSafeInteger(+value) || +value <= 0 || +value > 10000000) throw new Error("Invalid AI request limit.");
  return +value;
}
function provider(env) {
  if (!env.AI_API_KEY) return null;
  const name = env.AI_PROVIDER || "deepseek";
  if (!Object.hasOwn(targets, name)) throw new Error("Unsupported AI_PROVIDER.");
  const [endpoint, fallback] = targets[name];
  const url = new URL(endpoint || env.AI_ENDPOINT);
  const model = env.AI_MODEL || fallback;
  if (!model || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) {
    throw new Error("Configure an AI model and an HTTPS endpoint.");
  }
  return {
    name, model,
    request(task, messages, signal) {
      const stream = task === "chat";
      const body = {
        model, messages, stream,
        [name === "openai" ? "max_completion_tokens" : "max_tokens"]: maxOutput[task],
        ...(stream ? { stream_options: { include_usage: true } } : { response_format: { type: "json_object" } }),
      };
      if (name === "deepseek" && model === "deepseek-flash") body.thinking = { type: "disabled" };
      return fetch(url, {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.AI_API_KEY },
        body: JSON.stringify(body),
      });
    },
  };
}

function validate({ task, messages }) {
  if (typeof task !== "string" || !Object.hasOwn(maxOutput, task) || !Array.isArray(messages) ||
      messages.length < 2 || messages.length > 13 || messages[0]?.role !== "system" ||
      messages.at(-1)?.role !== "user" || (task !== "chat" && messages.length !== 2)) fail(400, "Invalid planning request.");
  return messages.map((m, i) => {
    if (!m || typeof m.content !== "string" || !m.content.trim() ||
        (i && !["user", "assistant"].includes(m.role))) fail(400, "Invalid message.");
    return { role: m.role, content: m.content };
  });
}

async function streamChat(response, res) {
  const decoder = new TextDecoder();
  let buffer = "", usage, bytes = 0;
  res.writeHead(200, { "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 4000000) throw new Error("Oversized stream");
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        res.end("data: [DONE]\n\n");
        return usage;
      }
      const event = JSON.parse(data);
      if (event.error) throw new Error("Provider error");
      if (event.usage) usage = event.usage;
      const choice = event.choices?.[0];
      if (!choice) continue;
      const delta = { content: choice.delta?.content || "" };
      res.write("data: " + JSON.stringify({ choices: [{ delta, finish_reason: choice.finish_reason }] }) + "\n\n");
    }
  }
  throw new Error("Interrupted response");
}

export function inference(db, env) {
  const driver = provider(env);
  const daily = positive(env.AI_DAILY_REQUESTS || 30);
  const global = positive(env.AI_GLOBAL_DAILY_REQUESTS || 300);
  // Until billing is configured, production access is an explicit operator grant.
  const allowed = new Set((env.AI_ACCOUNT_IDS ?? (env.NODE_ENV === "production" ? "" : "*")).split(",").map(s => s.trim()));
  const eligible = id => allowed.has("*") || allowed.has(id);
  async function status(id) {
    if (!driver || !eligible(id)) return null;
    const row = await one(db, `SELECT requests, completed, input_tokens, output_tokens FROM ai_usage
      WHERE bucket=$1 AND day=(now() AT TIME ZONE 'UTC')::date`, [id]);
    return { provider: driver.name, model: driver.model, limit: daily, used: row?.requests || 0,
      completed: row?.completed || 0, input: Number(row?.input_tokens || 0), output: Number(row?.output_tokens || 0) };
  }
  async function run(id, body, res) {
    if (!driver) fail(503, "Hosted AI is not configured.");
    if (!eligible(id)) fail(403, "Hosted AI is unavailable for this account.");
    const messages = validate(body);
    await limit(db, "ai:" + id, 15);
    const day = new Date().toISOString().slice(0, 10);
    // Reserve both budgets before the external call, including concurrent day batches.
    await db.transaction(async tx => {
      for (const [bucket, cap] of [["global", global], [id, daily]]) {
        const row = await one(tx, `INSERT INTO ai_usage AS u (day, bucket, requests) VALUES ($1,$2,1)
          ON CONFLICT (day,bucket) DO UPDATE SET requests=u.requests+1 WHERE u.requests < $3
          RETURNING requests`, [day, bucket, cap]);
        if (!row) fail(429, "Hosted AI daily limit reached. It resets at midnight UTC.");
      }
    });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.on("close", cancel);
    let usage, result;
    try {
      const response = await driver.request(body.task, messages, controller.signal);
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Provider unavailable");
      }
      if (body.task === "chat") usage = await streamChat(response, res);
      else {
        const data = await response.json();
        usage = data.usage;
        const choice = data.choices?.[0];
        if (typeof choice?.message?.content !== "string") throw new Error("Missing result");
        result = { choices: [{ message: { content: choice.message.content }, finish_reason: choice.finish_reason }] };
      }
    } catch {
      if (res.headersSent) {
        if (!res.destroyed) res.end('data: {"error":{"code":502,"message":"Hosted AI stream interrupted."}}\n\n');
        return;
      }
      fail(502, "Hosted AI could not complete the request. Please try later.");
    } finally {
      clearTimeout(timeout);
      res.off("close", cancel);
    }
    const tokens = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
    await db.query(`UPDATE ai_usage SET completed=completed+1, input_tokens=input_tokens+$3, output_tokens=output_tokens+$4
      WHERE day=$1 AND bucket IN ('global',$2)`, [day, id, tokens(usage?.prompt_tokens), tokens(usage?.completion_tokens)]);
    return result;
  }
  return { status, run };
}
