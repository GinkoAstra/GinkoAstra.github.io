import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontmatter } from "@astrojs/markdown-remark";

const exec = promisify(execFile);

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const SOURCE_ROOT = path.resolve(ROOT, "../Reseach/OpenSource/articles");
export const REVIEW_DIR = path.join(ROOT, ".review");
export const SOURCES_DIR = path.join(REVIEW_DIR, "sources");
export const FEEDBACK_DIR = path.join(REVIEW_DIR, "feedback");
export const RUNS_DIR = path.join(REVIEW_DIR, "runs");
// worktree 放在仓库外，避免 Vite 监听 29 份 tsconfig/package.json 后反复重启
export const WORKTREES_DIR = path.resolve(ROOT, "../Blog-review/worktrees");
export const MANIFEST_PATH = path.join(REVIEW_DIR, "channels.json");
export const MAIN_BRANCH = "main";

export const STATES = [
  "pending",
  "reviewing",
  "changes_requested",
  "approved",
  "merged",
  "published",
];

export const STATE_LABEL = {
  pending: "待评审",
  reviewing: "评审中",
  changes_requested: "待修改",
  approved: "已批准",
  merged: "已合并",
  published: "已发布",
};

const SLUG_RE = /^[a-z0-9-]+$/;

function now() {
  return new Date().toISOString();
}

function channelBranch(slug) {
  return `review/${slug}`;
}

async function git(args, cwd = ROOT) {
  const { stdout } = await exec("git", args, { cwd, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

async function gitOk(args, cwd = ROOT) {
  try {
    await git(args, cwd);
    return true;
  } catch {
    return false;
  }
}

async function ensureDirs() {
  await Promise.all([
    fs.mkdir(SOURCES_DIR, { recursive: true }),
    fs.mkdir(FEEDBACK_DIR, { recursive: true }),
    fs.mkdir(RUNS_DIR, { recursive: true }),
    fs.mkdir(WORKTREES_DIR, { recursive: true }),
  ]);
}

export async function readManifest() {
  try {
    return JSON.parse(await fs.readFile(MANIFEST_PATH, "utf8"));
  } catch {
    return { version: 1, updatedAt: now(), channels: {} };
  }
}

async function writeManifest(manifest) {
  manifest.updatedAt = now();
  await ensureDirs();
  await fs.writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function assertSlug(slug) {
  if (!SLUG_RE.test(slug ?? "")) {
    throw new Error(`非法 slug: ${slug}`);
  }
}

export async function getChannel(slug) {
  assertSlug(slug);
  const manifest = await readManifest();
  const channel = manifest.channels[slug];
  if (!channel) throw new Error(`通道不存在: ${slug}`);
  return channel;
}

function worktreePath(slug) {
  return path.join(WORKTREES_DIR, slug);
}

function articlePathIn(wt, slug) {
  return path.join(wt, "src/content/posts", `${slug}.md`);
}

function interactivePathIn(wt, slug) {
  return path.join(wt, "public/interactive", `${slug}.html`);
}

export function sourceArticlePath(slug) {
  return path.join(SOURCES_DIR, `${slug}.md`);
}

export function sourceInteractivePath(slug) {
  return path.join(SOURCES_DIR, `${slug}.html`);
}

export async function isOpen(slug) {
  return existsSync(path.join(worktreePath(slug), ".git"));
}

function parseReadmeSummaries(text) {
  const rows = new Map();
  for (const line of text.split("\n")) {
    const m = line.match(/^\|\s*`([a-z0-9-]+)`\s*\|\s*([^|]+?)\s*\|\s*(.+?)\s*\|\s*$/);
    if (m) rows.set(m[1], { project: m[2].trim(), summary: m[3].trim() });
  }
  return rows;
}

function yamlString(value) {
  return JSON.stringify(String(value));
}

function insertInteractiveMarker(body) {
  if (body.includes(":::interactive")) return body;
  const block = ":::interactive\n\n";
  const refs = body.search(/^##\s+参考资料\s*$/m);
  if (refs >= 0) {
    return `${body.slice(0, refs).trimEnd()}\n\n${block}${body.slice(refs)}`;
  }
  return `${body.trimEnd()}\n\n${block}`;
}

function composeArticle({ title, date, summary, project, body, hasInteractive = false }) {
  const projects = project
    .split("×")
    .map((s) => s.trim())
    .filter(Boolean);
  const tags = ["源码分析", ...projects];
  return [
    "---",
    `title: ${yamlString(title)}`,
    `date: ${yamlString(date)}`,
    'category: "tech"',
    `tags: [${tags.map(yamlString).join(", ")}]`,
    `summary: ${yamlString(summary)}`,
    `interactive: ${hasInteractive}`,
    `review_project: ${yamlString(project)}`,
    "---",
    "",
    hasInteractive ? insertInteractiveMarker(body) : body.trim(),
    "",
  ].join("\n");
}

export async function importChannels() {
  await ensureDirs();
  const postsDir = path.join(SOURCE_ROOT, "posts");
  const readme = await fs.readFile(path.join(SOURCE_ROOT, "README.md"), "utf8");
  const summaries = parseReadmeSummaries(readme);
  const manifest = await readManifest();
  const entries = (await fs.readdir(postsDir, { withFileTypes: true }))
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  let imported = 0;
  for (const slug of entries) {
    const indexPath = path.join(postsDir, slug, "index.md");
    if (!existsSync(indexPath)) continue;
    assertSlug(slug);
    const raw = await fs.readFile(indexPath, "utf8");
    const titleMatch = raw.match(/^#\s+(.+)$/m);
    if (!titleMatch) throw new Error(`${slug}: 找不到 H1 标题`);
    const title = titleMatch[1].trim();
    const body = raw.replace(/^#\s+.+\n+/, "");
    const meta = summaries.get(slug);
    if (!meta) throw new Error(`${slug}: README 表格里没有主线摘要`);
    const stat = await fs.stat(indexPath);
    const date = stat.mtime.toISOString().slice(0, 10);
    const interactiveSrc = path.join(postsDir, slug, "interactive.html");
    const hasInteractive = existsSync(interactiveSrc);
    const article = composeArticle({
      title,
      date,
      summary: meta.summary,
      project: meta.project,
      body,
      hasInteractive,
    });

    await fs.writeFile(sourceArticlePath(slug), article);
    if (hasInteractive) {
      await fs.copyFile(interactiveSrc, sourceInteractivePath(slug));
    }

    const existing = manifest.channels[slug];
    manifest.channels[slug] = {
      slug,
      title,
      project: meta.project,
      summary: meta.summary,
      sourceDir: path.join(postsDir, slug),
      branch: channelBranch(slug),
      worktree: path.relative(ROOT, worktreePath(slug)),
      state: existing?.state ?? "pending",
      createdAt: existing?.createdAt ?? now(),
      openedAt: existing?.openedAt ?? null,
      approvedAt: existing?.approvedAt ?? null,
      mergedAt: existing?.mergedAt ?? null,
      publishedAt: existing?.publishedAt ?? null,
    };
    imported += 1;
  }

  await writeManifest(manifest);
  return { imported, total: Object.keys(manifest.channels).length };
}

export async function openChannel(slug) {
  const channel = await getChannel(slug);
  const wt = worktreePath(slug);
  const manifest = await readManifest();

  if (await isOpen(slug)) {
    const manifest = await readManifest();
    const ch = manifest.channels[slug];
    if (ch.state === "pending") {
      ch.state = "reviewing";
      ch.openedAt = ch.openedAt ?? now();
      await writeManifest(manifest);
    }
    return { ...ch, opened: true, created: false };
  }

  if (existsSync(wt)) {
    throw new Error(`${channel.worktree} 已存在但不是有效的 worktree，请先清理`);
  }

  await ensureDirs();
  const branch = channelBranch(slug);
  const branchExists = Boolean((await git(["branch", "--list", branch])).trim());
  if (branchExists) {
    await git(["worktree", "add", wt, branch]);
  } else {
    await git(["worktree", "add", "-b", branch, wt, MAIN_BRANCH]);
  }

  await fs.mkdir(path.dirname(articlePathIn(wt, slug)), { recursive: true });
  await fs.mkdir(path.dirname(interactivePathIn(wt, slug)), { recursive: true });
  await fs.copyFile(sourceArticlePath(slug), articlePathIn(wt, slug));
  if (existsSync(sourceInteractivePath(slug))) {
    await fs.copyFile(sourceInteractivePath(slug), interactivePathIn(wt, slug));
  }

  await git(["add", `src/content/posts/${slug}.md`, `public/interactive/${slug}.html`], wt);
  await git(["commit", "-m", `review(${slug}): import ${channel.title}`], wt);

  const ch = manifest.channels[slug];
  ch.openedAt = ch.openedAt ?? now();
  if (ch.state === "pending") ch.state = "reviewing";
  await writeManifest(manifest);

  return { ...ch, opened: true, created: true };
}

export async function readArticle(slug) {
  const channel = await getChannel(slug);
  const wtArticle = articlePathIn(worktreePath(slug), slug);
  const file = (await isOpen(slug)) ? wtArticle : sourceArticlePath(slug);
  return {
    markdown: await fs.readFile(file, "utf8"),
    fromWorktree: file === wtArticle,
    channel,
  };
}

export function validateMarkdown(markdown) {
  const parsed = parseFrontmatter(markdown, { frontmatter: "remove" });
  const fm = parsed.frontmatter ?? {};
  for (const key of ["title", "date", "category", "summary"]) {
    if (!fm[key] || typeof fm[key] !== "string") {
      throw new Error(`frontmatter 缺少字符串字段: ${key}`);
    }
  }
  if (!["project", "tech", "math"].includes(fm.category)) {
    throw new Error(`category 必须是 project/tech/math，当前为 ${fm.category}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fm.date)) {
    throw new Error(`date 必须是 YYYY-MM-DD，当前为 ${fm.date}`);
  }
  if (/^#\s+/m.test(parsed.content)) {
    throw new Error("正文不要再写一级标题，标题由 Blog 模板渲染");
  }
  return { frontmatter: fm, body: parsed.content };
}

async function commitWorktree(slug, message) {
  const wt = worktreePath(slug);
  await git(["add", `src/content/posts/${slug}.md`], wt);
  const staged = await git(["diff", "--cached", "--name-only"], wt);
  if (!staged) return null;
  await git(["commit", "-m", message], wt);
  return git(["rev-parse", "--short", "HEAD"], wt);
}

export async function saveArticle(slug, markdown) {
  await getChannel(slug);
  validateMarkdown(markdown);
  if (!(await isOpen(slug))) await openChannel(slug);
  await fs.writeFile(articlePathIn(worktreePath(slug), slug), markdown);
  const commit = await commitWorktree(slug, `review(${slug}): manual edit`);
  const manifest = await readManifest();
  manifest.channels[slug].state = "reviewing";
  await writeManifest(manifest);
  return { commit, state: "reviewing" };
}

export async function commitChannel(slug, message) {
  await getChannel(slug);
  if (!(await isOpen(slug))) throw new Error(`通道尚未打开: ${slug}`);
  const commit = await commitWorktree(slug, message || `review(${slug}): update`);
  const manifest = await readManifest();
  manifest.channels[slug].state = "reviewing";
  await writeManifest(manifest);
  return { commit };
}

function feedbackPath(slug) {
  return path.join(FEEDBACK_DIR, `${slug}.jsonl`);
}

export async function readFeedback(slug) {
  try {
    const text = await fs.readFile(feedbackPath(slug), "utf8");
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function appendFeedback(slug, { role = "user", quote = "", body = "" }) {
  await getChannel(slug);
  if (!body.trim()) throw new Error("反馈内容不能为空");
  await ensureDirs();
  const entry = {
    id: randomUUID().slice(0, 8),
    ts: now(),
    role: role === "agent" ? "agent" : "user",
    quote: String(quote).trim().slice(0, 500),
    body: String(body).trim(),
    resolved: role === "agent",
  };
  await fs.appendFile(feedbackPath(slug), `${JSON.stringify(entry)}\n`);
  return entry;
}

export async function resolveFeedback(slug, id, resolved = true) {
  await getChannel(slug);
  const entries = await readFeedback(slug);
  let hit = false;
  for (const e of entries) {
    if (e.id === id) {
      e.resolved = resolved;
      hit = true;
    }
  }
  if (!hit) throw new Error(`反馈不存在: ${id}`);
  await fs.writeFile(
    feedbackPath(slug),
    `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`,
  );
  return entries.find((e) => e.id === id);
}

export async function setState(slug, state) {
  if (!STATES.includes(state)) throw new Error(`未知状态: ${state}`);
  const manifest = await readManifest();
  const ch = manifest.channels[slug];
  if (!ch) throw new Error(`通道不存在: ${slug}`);
  ch.state = state;
  if (state === "approved") ch.approvedAt = now();
  if (state === "merged") ch.mergedAt = now();
  if (state === "published") ch.publishedAt = now();
  await writeManifest(manifest);
  return ch;
}

export async function unresolvedCount(slug) {
  return (await readFeedback(slug)).filter((e) => e.role === "user" && !e.resolved).length;
}

export async function channelStatus(slug) {
  const channel = await getChannel(slug);
  const opened = await isOpen(slug);
  let dirty = false;
  let commits = [];
  if (opened) {
    const wt = worktreePath(slug);
    dirty = Boolean(await git(["status", "--porcelain"], wt));
    if (await gitOk(["rev-parse", "--verify", "HEAD"], wt)) {
      commits = (await git(["log", "--oneline", "-5"], wt)).split("\n").filter(Boolean);
    }
  }
  return {
    ...channel,
    opened,
    dirty,
    commits,
    unresolved: await unresolvedCount(slug),
  };
}

export async function listChannels() {
  const manifest = await readManifest();
  const channels = await Promise.all(
    Object.values(manifest.channels).map((c) => channelStatus(c.slug)),
  );
  channels.sort((a, b) => a.project.localeCompare(b.project) || a.slug.localeCompare(b.slug));
  return channels;
}

export async function pendingFeedback() {
  const channels = await listChannels();
  const out = [];
  for (const ch of channels) {
    const entries = await readFeedback(ch.slug);
    const pending = entries.filter((e) => e.role === "user" && !e.resolved);
    if (pending.length) out.push({ ...ch, pending });
  }
  return out;
}

export async function mergeChannel(slug) {
  const channel = await getChannel(slug);
  if (channel.state !== "approved") {
    throw new Error(`只有 approved 状态可以合并，当前为 ${channel.state}`);
  }
  if (!(await isOpen(slug))) throw new Error(`通道尚未打开: ${slug}`);
  const wt = worktreePath(slug);
  if (await git(["status", "--porcelain"], wt)) {
    throw new Error("worktree 有未提交改动，请先保存或提交");
  }
  if (await git(["status", "--porcelain", "--untracked-files=no"])) {
    throw new Error("main 工作区有未提交改动，请先处理后再合并");
  }
  await git(["merge", "--no-ff", channelBranch(slug), "-m", `publish(${slug}): ${channel.title}`]);
  const merged = await setState(slug, "merged");
  return { channel: merged, commit: await git(["rev-parse", "--short", "HEAD"]) };
}

export async function setPublished(slug) {
  return setState(slug, "published");
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function runMetaPath(slug) {
  return path.join(RUNS_DIR, `${slug}.json`);
}

export async function latestRun(slug) {
  assertSlug(slug);
  try {
    const meta = JSON.parse(await fs.readFile(runMetaPath(slug), "utf8"));
    if (meta.status === "running" && !pidAlive(meta.pid)) meta.status = "lost";
    return meta;
  } catch {
    return null;
  }
}

export async function readRunLog(slug, lines = 60) {
  const meta = await latestRun(slug);
  if (!meta?.logPath) return "";
  try {
    const text = await fs.readFile(meta.logPath, "utf8");
    return text.split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

export async function startAgentRun(slug) {
  const channel = await getChannel(slug);
  if (!(await isOpen(slug))) throw new Error(`通道尚未打开: ${slug}`);
  if (["merged", "published"].includes(channel.state)) {
    throw new Error("已合并或已发布的通道不再启动改稿");
  }
  const prev = await latestRun(slug);
  if (prev?.status === "running" && pidAlive(prev.pid)) {
    throw new Error("已有 Agent 在运行，等它结束再启动");
  }
  if (prev?.status === "starting" && Date.now() - Date.parse(prev.startedAt) < 60_000) {
    throw new Error("Agent 正在启动，请稍候");
  }

  const feedback = (await readFeedback(slug)).filter((e) => e.role === "user" && !e.resolved);
  await ensureDirs();
  const id = String(Date.now());
  const meta = {
    id,
    slug,
    status: "starting",
    pid: null,
    startedAt: now(),
    endedAt: null,
    exitCode: null,
    commit: null,
    logPath: path.join(RUNS_DIR, `${slug}-${id}.log`),
    feedbackIds: feedback.map((e) => e.id),
    message: "",
  };
  await fs.writeFile(runMetaPath(slug), `${JSON.stringify(meta, null, 2)}\n`);

  const child = spawn(
    process.execPath,
    [path.join(ROOT, "scripts", "review-run-agent.mjs"), slug, id],
    { cwd: ROOT, detached: true, stdio: "ignore" },
  );
  child.unref();

  const manifest = await readManifest();
  manifest.channels[slug].state = "reviewing";
  await writeManifest(manifest);

  return { ...meta, pid: child.pid, feedbackCount: feedback.length };
}

export { worktreePath };
