import fs from "node:fs";
import {
  appendFeedback,
  getChannel,
  latestRun,
  listChannels,
  openChannel,
  readRunLog,
  resolveFeedback,
  saveArticle,
  setChannelModel,
  setState,
  sourceInteractivePath,
  startAgentRun,
} from "./core.mjs";

const MAX_BODY = 4 * 1024 * 1024;
const LOCAL = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(new Error("JSON 解析失败"));
      }
    });
    req.on("error", reject);
  });
}

export function reviewApi() {
  return {
    name: "astra-review-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (!url.pathname.startsWith("/api/review/")) return next();

        if (!LOCAL.has(req.socket.remoteAddress)) {
          send(res, 403, { error: "评审 API 只接受本机请求" });
          return;
        }

        try {
          if (req.method === "GET" && url.pathname === "/api/review/channels") {
            send(res, 200, { channels: await listChannels() });
            return;
          }

          if (req.method === "GET" && url.pathname === "/api/review/run") {
            const slug = url.searchParams.get("slug") ?? "";
            send(res, 200, {
              run: await latestRun(slug),
              log: await readRunLog(slug, 60),
            });
            return;
          }

          if (req.method === "GET" && url.pathname === "/api/review/interactive") {
            const slug = url.searchParams.get("slug") ?? "";
            await getChannel(slug);
            const file = sourceInteractivePath(slug);
            if (!fs.existsSync(file)) {
              send(res, 404, { error: "该通道没有交互页" });
              return;
            }
            res.statusCode = 200;
            res.setHeader("content-type", "text/html; charset=utf-8");
            res.setHeader("cache-control", "no-store");
            fs.createReadStream(file).pipe(res);
            return;
          }

          if (req.method !== "POST") {
            send(res, 405, { error: "method not allowed" });
            return;
          }

          const payload = await readBody(req);

          if (url.pathname === "/api/review/open") {
            send(res, 200, { channel: await openChannel(payload.slug) });
            return;
          }

          if (url.pathname === "/api/review/finish") {
            send(res, 200, { run: await startAgentRun(payload.slug, payload.model) });
            return;
          }

          if (url.pathname === "/api/review/model") {
            send(res, 200, { channel: await setChannelModel(payload.slug, payload.model) });
            return;
          }

          if (url.pathname === "/api/review/save") {
            send(res, 200, await saveArticle(payload.slug, String(payload.markdown ?? "")));
            return;
          }

          if (url.pathname === "/api/review/feedback") {
            send(res, 200, {
              entry: await appendFeedback(payload.slug, {
                role: payload.role,
                quote: payload.quote,
                body: payload.body,
              }),
            });
            return;
          }

          if (url.pathname === "/api/review/resolve") {
            send(res, 200, {
              entry: await resolveFeedback(payload.slug, payload.id, payload.resolved !== false),
            });
            return;
          }

          if (url.pathname === "/api/review/state") {
            if (!["reviewing", "changes_requested", "approved"].includes(payload.state)) {
              send(res, 400, { error: "该接口只接受 reviewing / changes_requested / approved" });
              return;
            }
            await saveDraftIfRequested(payload);
            send(res, 200, { channel: await setState(payload.slug, payload.state) });
            return;
          }

          send(res, 404, { error: "unknown endpoint" });
        } catch (error) {
          send(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      });
    },
  };
}

async function saveDraftIfRequested(payload) {
  if (typeof payload.markdown === "string" && payload.markdown.trim()) {
    await saveArticle(payload.slug, payload.markdown);
  }
}
