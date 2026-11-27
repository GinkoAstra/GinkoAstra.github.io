import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import {
  ROOT,
  SOURCE_ROOT,
  REVIEW_DIR,
  readManifest,
  getChannel,
  assertSlug,
} from "./core.mjs";

const exec = promisify(execFile);

export const QODER_PROJECTS = path.join(os.homedir(), ".qoder/projects/-home-yixin-Project-Blog");
export const HISTORY_DIR = path.join(SOURCE_ROOT, ".history");
export const ARCHIVE_LOG_DIR = path.join(REVIEW_DIR, "archive");
export const ARCHIVE_LOG = path.join(ARCHIVE_LOG_DIR, "archive.jsonl");
const QO_VIEW = path.join(os.homedir(), ".local/bin/qo-view");
const SESSION_FD_RE = /\.qoder\/logs\/sessions\/[^/]+\/([0-9a-f-]{36})\/segments\//;
// 文章会话的第二个用户消息就是 /new-article；其他会话提到它都在很靠后的位置
const QUALIFY_LINES = 40;
// 真正的文章会话每次工具调用都带 posts/<slug>/ 路径，量级在几百；偶尔提到的只有个位数
const MIN_MENTIONS = 20;
const TERM_WAIT_MS = 5000;
const SHELL_RE = /^(bash|zsh|sh|fish)$/;

export function sessionIdOfPid(pid) {
  let fds;
  try {
    fds = fsSync.readdirSync(`/proc/${pid}/fd`);
  } catch {
    return null;
  }
  for (const fd of fds) {
    let target;
    try {
      target = fsSync.readlinkSync(`/proc/${pid}/fd/${fd}`);
    } catch {
      continue;
    }
    const match = target.match(SESSION_FD_RE);
    if (match) return match[1];
  }
  return null;
}

export function ancestorChain(pid) {
  const chain = [];
  let current = pid;
  for (let hops = 0; hops < 64 && current > 1; hops += 1) {
    chain.push(current);
    try {
      const status = fsSync.readFileSync(`/proc/${current}/status`, "utf8");
      const next = Number(status.match(/^PPid:\s+(\d+)/m)?.[1]);
      if (!next || next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return chain;
}

export function callerSessionId() {
  for (const pid of ancestorChain(process.pid)) {
    let comm;
    try {
      comm = fsSync.readFileSync(`/proc/${pid}/comm`, "utf8").trim();
    } catch {
      continue;
    }
    if (comm === "qodercli") return sessionIdOfPid(pid);
  }
  return null;
}

export function pidsForSession(sessionId) {
  const protectedPids = new Set(ancestorChain(process.pid));
  const pids = [];
  for (const entry of fsSync.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (protectedPids.has(pid)) continue;
    if (sessionIdOfPid(pid) === sessionId) pids.push(pid);
  }
  return pids;
}

async function tmuxPanes() {
  try {
    const { stdout } = await exec(
      "tmux",
      [
        "list-panes",
        "-a",
        "-F",
        "#{session_name}:#{window_index}.#{pane_index}\t#{pane_pid}\t#{pane_current_command}\t#{window_panes}",
      ],
      { timeout: 5000 },
    );
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [pane, panePid, currentCommand, windowPanes] = line.split("\t");
        return {
          pane,
          target: pane.replace(/\.\d+$/, ""),
          panePid: Number(panePid),
          currentCommand,
          onlyPane: windowPanes === "1",
        };
      });
  } catch {
    return [];
  }
}

export async function tmuxTargetForPid(pid) {
  const chain = new Set(ancestorChain(pid));
  return (await tmuxPanes()).find((pane) => chain.has(pane.panePid)) ?? null;
}

async function scanSession(file, slug) {
  const needle = `posts/${slug}/`;
  let firstNewArticle = null;
  let count = 0;
  let lineNo = 0;
  const stream = fsSync.createReadStream(file, { encoding: "utf8" });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      lineNo += 1;
      if (firstNewArticle === null && line.includes("new-article")) firstNewArticle = lineNo;
      count += line.split(needle).length - 1;
      if (lineNo >= QUALIFY_LINES && firstNewArticle === null) break;
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  const qualified = firstNewArticle !== null && firstNewArticle <= QUALIFY_LINES && count > 0;
  return { qualified, count, firstNewArticle };
}

export async function findArticleSession(slug, { excludeSessionId = null } = {}) {
  let files;
  try {
    files = (await fs.readdir(QODER_PROJECTS)).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return null;
  }
  const candidates = [];
  for (const name of files) {
    const sessionId = name.replace(/\.jsonl$/, "");
    if (sessionId === excludeSessionId) continue;
    const scan = await scanSession(path.join(QODER_PROJECTS, name), slug);
    if (scan.qualified) candidates.push({ sessionId, ...scan });
  }
  candidates.sort((a, b) => b.count - a.count);
  const best = candidates[0];
  if (!best || best.count < MIN_MENTIONS) return null;
  return best;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pidAlive = (pid) => fsSync.existsSync(`/proc/${pid}`);

export async function closeSession({ pid, tmux, dryRun = false }) {
  const result = { pid, killed: false, stillAlive: false, tmuxClosed: false, tmuxSkipped: null };
  if (dryRun) return result;
  if (!pidAlive(pid)) return result;
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
  for (let waited = 0; waited < TERM_WAIT_MS && pidAlive(pid); waited += 200) await sleep(200);
  if (pidAlive(pid)) {
    result.stillAlive = true;
    return result;
  }
  result.killed = true;
  if (!tmux) return result;
  const pane = (await tmuxPanes()).find((p) => p.panePid === tmux.panePid);
  if (!pane) return result;
  if (!SHELL_RE.test(pane.currentCommand)) {
    result.tmuxSkipped = `pane now runs ${pane.currentCommand}`;
    return result;
  }
  if (!pane.onlyPane) {
    result.tmuxSkipped = "window has other panes";
    return result;
  }
  try {
    await exec("tmux", ["kill-window", "-t", pane.target], { timeout: 5000 });
    result.tmuxClosed = true;
  } catch (error) {
    result.tmuxSkipped = error.message.split("\n")[0];
  }
  return result;
}

async function renderTranscript(sessionId, dest) {
  const { stdout } = await exec(QO_VIEW, [sessionId], {
    maxBuffer: 512 * 1024 * 1024,
    timeout: 180_000,
  });
  if (!stdout.trim()) throw new Error("qo-view produced empty output");
  await fs.writeFile(dest, stdout);
}

async function countFiles(dir) {
  let total = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    total += entry.isDirectory() ? await countFiles(path.join(dir, entry.name)) : 1;
  }
  return total;
}

async function copyVerified(src, dest, { recursive = false } = {}) {
  await fs.cp(src, dest, { recursive });
  if (recursive) {
    const [a, b] = [await countFiles(src), await countFiles(dest)];
    if (a !== b) throw new Error(`copy mismatch ${src}: ${a} vs ${b} files`);
  } else {
    const [a, b] = [await fs.stat(src), await fs.stat(dest)];
    if (a.size !== b.size) throw new Error(`copy mismatch ${src}: ${a.size} vs ${b.size} bytes`);
  }
}

export async function archiveArticle(slug, { dryRun = false, force = false, excludeSessionId = callerSessionId() } = {}) {
  assertSlug(slug);
  const channel = await getChannel(slug);
  if (channel.state !== "published" && !force) {
    throw new Error(`通道尚未发布: ${channel.state}`);
  }
  const found = await findArticleSession(slug, { excludeSessionId });
  const sessionMd = path.join(SOURCE_ROOT, "posts", slug, "SESSION.md");
  if (!found && !fsSync.existsSync(sessionMd) && !fsSync.existsSync(path.join(HISTORY_DIR, slug))) {
    return { slug, skipped: "nothing-to-archive", warnings: [] };
  }
  const warnings = [];
  if (!found) warnings.push(`no qualified session (>= ${MIN_MENTIONS} mentions); archiving files only`);
  const sessionId = found?.sessionId ?? null;
  const jsonl = sessionId ? path.join(QODER_PROJECTS, `${sessionId}.jsonl`) : null;
  const sidecar = sessionId ? path.join(QODER_PROJECTS, sessionId) : null;
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = path.join(HISTORY_DIR, slug);
  const destMeta = path.join(dest, "meta.json");
  const pids = sessionId ? pidsForSession(sessionId) : [];
  const tmux = {};
  for (const pid of pids) tmux[pid] = await tmuxTargetForPid(pid);

  let previous = null;
  if (fsSync.existsSync(dest)) {
    try {
      previous = JSON.parse(await fs.readFile(destMeta, "utf8"));
    } catch {
      previous = null;
    }
  }
  // 没找到新会话，或找到的就是已归档的那个：已有归档更完整，不覆盖
  const sameSession = Boolean(previous?.sessionId) && (sessionId === null || previous.sessionId === sessionId);
  if (!force && sameSession) return { slug, skipped: "already-archived", dest, dryRun };

  const result = {
    slug,
    sessionId,
    sessionCount: found?.count ?? 0,
    excludeSessionId,
    pids,
    tmux: Object.values(tmux).filter(Boolean).map((t) => ({ target: t.target, onlyPane: t.onlyPane })),
    sessionMd: fsSync.existsSync(sessionMd),
    dest,
    killed: [],
    stillAlive: [],
    tmuxClosed: [],
    tmuxSkipped: {},
    warnings,
    dryRun,
  };
  if (dryRun) return result;

  if (previous) {
    // 恢复后开了新一轮：旧一轮的归档改名保留
    if (previous.sessionId && sessionId && previous.sessionId !== sessionId) {
      await fs.rename(dest, `${dest}.prev-${previous.sessionId.slice(0, 8)}`);
    } else {
      await fs.rename(dest, `${dest}.bak-${ts}`);
    }
  }

  const tmp = path.join(HISTORY_DIR, `.tmp-${slug}-${ts}`);
  await fs.mkdir(tmp, { recursive: true });
  let transcript = "skipped";
  if (sessionId) {
    try {
      await renderTranscript(sessionId, path.join(tmp, "transcript.md"));
      transcript = "ok";
    } catch (error) {
      transcript = "failed";
      warnings.push(`transcript: ${error.message.split("\n")[0]}`);
    }
  }

  // 先结束进程再复制：退出时 qodercli 会回写 sidecar，也会让 jsonl 继续增长
  for (const pid of pids) {
    const closed = await closeSession({ pid, tmux: tmux[pid] });
    if (closed.killed) result.killed.push(pid);
    if (closed.stillAlive) result.stillAlive.push(pid);
    if (closed.tmuxClosed) result.tmuxClosed.push(tmux[pid].target);
    if (closed.tmuxSkipped) result.tmuxSkipped[pid] = closed.tmuxSkipped;
  }

  if (sessionId) {
    await copyVerified(jsonl, path.join(tmp, "session.jsonl"));
    if (fsSync.existsSync(sidecar)) await copyVerified(sidecar, path.join(tmp, "sidecar"), { recursive: true });
  }
  if (fsSync.existsSync(sessionMd)) await copyVerified(sessionMd, path.join(tmp, "SESSION.md"));
  await fs.writeFile(
    path.join(tmp, "meta.json"),
    `${JSON.stringify(
      {
        slug,
        title: channel.title,
        sessionId,
        publishedAt: channel.publishedAt ?? null,
        archivedAt: new Date().toISOString(),
        transcript,
        warnings,
      },
      null,
      2,
    )}\n`,
  );
  await fs.rename(tmp, dest);

  // dest 完整之后才删源
  if (sessionId) {
    await fs.unlink(jsonl);
    if (fsSync.existsSync(sidecar)) await fs.rm(sidecar, { recursive: true, force: true });
  }
  if (fsSync.existsSync(sessionMd)) await fs.unlink(sessionMd);
  await fs.rm(`${dest}.bak-${ts}`, { recursive: true, force: true });

  await fs.mkdir(ARCHIVE_LOG_DIR, { recursive: true });
  await fs.appendFile(ARCHIVE_LOG, `${JSON.stringify({ ts: new Date().toISOString(), ...result })}\n`);
  return result;
}

export async function archivePublished({ dryRun = false, force = false } = {}) {
  const manifest = await readManifest();
  const slugs = Object.values(manifest.channels)
    .filter((channel) => channel.state === "published")
    .map((channel) => channel.slug);
  const results = [];
  for (const slug of slugs) {
    try {
      results.push(await archiveArticle(slug, { dryRun, force }));
    } catch (error) {
      results.push({ slug, error: error.message });
    }
  }
  return results;
}

export async function scheduleArchive(slug, { excludeSessionId = callerSessionId() } = {}) {
  await fs.mkdir(ARCHIVE_LOG_DIR, { recursive: true });
  const logPath = path.join(ARCHIVE_LOG_DIR, `${slug}.log`);
  const log = fsSync.openSync(logPath, "a");
  const args = [path.join(ROOT, "scripts/review-archive.mjs"), slug];
  if (excludeSessionId) args.push("--exclude-session", excludeSessionId);
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", log, log],
  });
  child.unref();
  fsSync.closeSync(log);
  return { pid: child.pid, log: logPath };
}
