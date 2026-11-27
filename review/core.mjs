import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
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
export const BACKUPS_DIR = path.join(REVIEW_DIR, "backups");
// worktree 放在仓库外，避免 Vite 监听 29 份 tsconfig/package.json 后反复重启
export const WORKTREES_DIR = path.resolve(ROOT, "../Blog-review/worktrees");
export const MANIFEST_PATH = path.join(REVIEW_DIR, "channels.json");
export const MAIN_BRANCH = "main";

const REVIEW_CLI = process.env.QODERCLI || "qodercli";
const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._/+-]{0,63}$/;
let modelCache = { at: 0, models: [] };

export async function listReviewModels() {
  if (modelCache.models.length && Date.now() - modelCache.at < 5 * 60_000) {
    return modelCache.models;
  }
  try {
    const { stdout } = await exec(REVIEW_CLI, ["--list-models"], {
      cwd: ROOT,
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    });
    const models = stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && line !== "MODEL" && MODEL_NAME_RE.test(line));
    modelCache = { at: Date.now(), models };
  } catch {
    modelCache = { at: Date.now(), models: [] };
  }
  return modelCache.models;
}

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
    fs.mkdir(BACKUPS_DIR, { recursive: true }),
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

function frontmatterDate(markdown) {
  const fm = parseFrontmatter(markdown, { frontmatter: "remove" }).frontmatter ?? {};
  const value = fm.date instanceof Date ? fm.date.toISOString().slice(0, 10) : String(fm.date ?? "");
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

function renderFrontmatter({
  title,
  date,
  category = "tech",
  tags,
  summary,
  interactive = false,
  reviewProject = "",
}) {
  return [
    "---",
    `title: ${yamlString(title)}`,
    `date: ${yamlString(date)}`,
    `category: ${yamlString(category)}`,
    `tags: [${tags.map(yamlString).join(", ")}]`,
    `summary: ${yamlString(summary)}`,
    `interactive: ${interactive}`,
    `review_project: ${yamlString(reviewProject)}`,
    "---",
    "",
  ].join("\n");
}

function composeArticle({ title, date, summary, project, body, hasInteractive = false }) {
  const projects = project
    .split("×")
    .map((s) => s.trim())
    .filter(Boolean);
  const frontmatter = renderFrontmatter({
    title,
    date,
    tags: ["源码分析", ...projects],
    summary,
    interactive: hasInteractive,
    reviewProject: project,
  });
  return `${frontmatter}${hasInteractive ? insertInteractiveMarker(body) : body.trim()}\n`;
}

// 生产线 index.md 是 H1 + 正文，且可能被直接覆盖进评审通道；
// 读、存、同步前统一补回 Blog frontmatter，避免校验直接失败
function normalizeBlogMarkdown(markdown, channel) {
  const parsed = parseFrontmatter(markdown, { frontmatter: "remove" });
  const fm = parsed.frontmatter ?? {};
  const h1 = parsed.content.match(/^#\s+(.+)\n?/);
  const missing = ["title", "date", "category", "summary"].some(
    (key) => !fm[key] || typeof fm[key] !== "string",
  );
  if (!missing && !/^#\s+/m.test(parsed.content)) return markdown;

  const title =
    (typeof fm.title === "string" && fm.title) || h1?.[1]?.trim() || channel.title || "";
  if (!title) return markdown;

  const rawDate = fm.date instanceof Date ? fm.date.toISOString().slice(0, 10) : String(fm.date ?? "");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
    ? rawDate
    : String(channel.createdAt ?? channel.openedAt ?? "").slice(0, 10) ||
      new Date().toISOString().slice(0, 10);
  const category = ["project", "tech", "math"].includes(fm.category) ? fm.category : "tech";
  const project =
    (typeof fm.review_project === "string" && fm.review_project) || channel.project || "";
  const tags =
    Array.isArray(fm.tags) && fm.tags.length
      ? fm.tags.map(String)
      : ["源码分析", ...project.split("×").map((s) => s.trim()).filter(Boolean)];
  const summary = (typeof fm.summary === "string" && fm.summary) || channel.summary || "";
  const interactive =
    typeof fm.interactive === "boolean" ? fm.interactive : parsed.content.includes(":::interactive");
  const body = h1 ? parsed.content.replace(/^#\s+.+\n+/, "") : parsed.content;
  return `${renderFrontmatter({
    title,
    date,
    category,
    tags,
    summary,
    interactive,
    reviewProject: project,
  })}${body}`;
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
    const existing = manifest.channels[slug];
    let date = "";
    if (existsSync(sourceArticlePath(slug))) {
      try {
        date = frontmatterDate(await fs.readFile(sourceArticlePath(slug), "utf8"));
      } catch {
        date = "";
      }
    }
    // 源稿被生产线格式覆盖后 frontmatter 会丢，优先沿用通道创建日而不是文件 mtime
    date ||= String(existing?.createdAt ?? existing?.openedAt ?? "").slice(0, 10);
    date ||= stat.mtime.toISOString().slice(0, 10);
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

    manifest.channels[slug] = {
      slug,
      title,
      project: meta.project,
      summary: meta.summary,
      sourceDir: path.join(postsDir, slug),
      branch: channelBranch(slug),
      worktree: path.relative(ROOT, worktreePath(slug)),
      state: existing?.state ?? "pending",
      model: existing?.model ?? null,
      createdAt: existing?.createdAt ?? now(),
      openedAt: existing?.openedAt ?? null,
      approvedAt: existing?.approvedAt ?? null,
      mergedAt: existing?.mergedAt ?? null,
      publishedAt: existing?.publishedAt ?? null,
    };
    imported += 1;
  }

  await writeManifest(manifest);

  const synced = [];
  for (const slug of Object.keys(manifest.channels)) {
    if (["merged", "published"].includes(manifest.channels[slug].state)) continue;
    if (!(await isOpen(slug))) continue;
    try {
      synced.push(await syncChannel(slug, { commit: false }));
    } catch (error) {
      synced.push({ slug, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { imported, total: Object.keys(manifest.channels).length, synced };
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
    markdown: normalizeBlogMarkdown(await fs.readFile(file, "utf8"), channel),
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

async function commitWorktree(slug, message, files = [`src/content/posts/${slug}.md`]) {
  const wt = worktreePath(slug);
  await git(["add", ...files], wt);
  const staged = await git(["diff", "--cached", "--name-only"], wt);
  if (!staged) return null;
  await git(["commit", "-m", message], wt);
  return git(["rev-parse", "--short", "HEAD"], wt);
}

function splitFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  return match
    ? { frontmatter: match[0], body: markdown.slice(match[0].length) }
    : { frontmatter: "", body: markdown };
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function mergeBodies(current, base, other) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "review-sync-"));
  const files = ["current.md", "base.md", "source.md"].map((name) => path.join(dir, name));
  await Promise.all([
    fs.writeFile(files[0], current),
    fs.writeFile(files[1], base),
    fs.writeFile(files[2], other),
  ]);
  try {
    const { stdout } = await exec(
      "git",
      [
        "merge-file",
        "-p",
        "--diff3",
        "-L",
        "worktree",
        "-L",
        "import",
        "-L",
        "source",
        ...files,
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    return { clean: true, body: stdout };
  } catch (error) {
    if (error.code === 1) return { clean: false, body: error.stdout };
    throw error;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function importBaseBody(slug) {
  const wt = worktreePath(slug);
  const rel = `src/content/posts/${slug}.md`;
  const first = (await git(["log", "--reverse", "--format=%H", "--", rel], wt))
    .split("\n")
    .filter(Boolean)[0];
  if (!first) return "";
  const imported = splitFrontmatter(await git(["show", `${first}:${rel}`], wt));
  return imported.body ? `${imported.body.replace(/\s+$/, "")}\n` : "";
}

export async function syncChannel(slug, { commit = true } = {}) {
  const channel = await getChannel(slug);
  if (["merged", "published"].includes(channel.state)) {
    throw new Error(`通道状态为「${STATE_LABEL[channel.state]}」，不再同步`);
  }
  if (!(await isOpen(slug))) {
    return { slug, opened: false, changed: false, strategy: "none" };
  }

  await ensureDirs();
  const wt = worktreePath(slug);
  const rel = `src/content/posts/${slug}.md`;
  const wtArticle = articlePathIn(wt, slug);
  const currentRaw = await fs.readFile(wtArticle, "utf8");
  const sourceRaw = await fs.readFile(sourceArticlePath(slug), "utf8");
  const currentMarkdown = normalizeBlogMarkdown(currentRaw, channel);
  const sourceMarkdown = normalizeBlogMarkdown(sourceRaw, channel);
  const current = splitFrontmatter(currentMarkdown);
  const source = splitFrontmatter(sourceMarkdown);
  if (!current.frontmatter) throw new Error("worktree 文章缺少 frontmatter");
  if (!source.frontmatter) throw new Error(".review/sources 文章缺少 frontmatter");

  const currentBody = `${current.body.replace(/\s+$/, "")}\n`;
  const sourceBody = `${source.body.replace(/\s+$/, "")}\n`;
  let body = currentBody;
  let strategy = "same";
  if (currentBody !== sourceBody) {
    const base = await importBaseBody(slug);
    if (base) {
      const merged = await mergeBodies(currentBody, base, sourceBody);
      const conflictPath = path.join(BACKUPS_DIR, `${slug}-${timestamp()}.merge.md`);
      if (!merged.clean) {
        await fs.writeFile(conflictPath, `${current.frontmatter}${merged.body}`);
        throw new Error(
          `三方合并冲突，worktree 未改动；冲突结果: ${path.relative(ROOT, conflictPath)}`,
        );
      }
      body = `${merged.body.replace(/\s+$/, "")}\n`;
      strategy = "merge";
    } else {
      body = sourceBody;
      strategy = "replace";
    }
  }

  let nextMarkdown = `${source.frontmatter}${body}`;
  if (!nextMarkdown.endsWith("\n")) nextMarkdown += "\n";
  const articleChanged = nextMarkdown !== currentRaw;
  const backup = {};
  if (articleChanged) {
    const p = path.join(BACKUPS_DIR, `${slug}-${timestamp()}.md`);
    await fs.writeFile(p, currentRaw);
    backup.article = path.relative(ROOT, p);
    await fs.writeFile(wtArticle, nextMarkdown);
  }

  let interactiveChanged = false;
  if (existsSync(sourceInteractivePath(slug))) {
    const nextHtml = await fs.readFile(sourceInteractivePath(slug));
    const wtHtml = interactivePathIn(wt, slug);
    let currentHtml = null;
    try {
      currentHtml = await fs.readFile(wtHtml);
    } catch {
      currentHtml = null;
    }
    if (!currentHtml || !nextHtml.equals(currentHtml)) {
      if (currentHtml) {
        const p = path.join(BACKUPS_DIR, `${slug}-${timestamp()}.html`);
        await fs.writeFile(p, currentHtml);
        backup.interactive = path.relative(ROOT, p);
      }
      await fs.mkdir(path.dirname(wtHtml), { recursive: true });
      await fs.writeFile(wtHtml, nextHtml);
      interactiveChanged = true;
    }
  }

  const files = [];
  if (articleChanged) files.push(rel);
  if (interactiveChanged) files.push(`public/interactive/${slug}.html`);
  const commitHash = files.length && commit
    ? await commitWorktree(slug, `review(${slug}): sync from source`, files)
    : null;
  const pending = files.length
    ? Boolean(await git(["status", "--porcelain", "--", ...files], wt))
    : false;

  let state = channel.state;
  if (files.length) {
    const manifest = await readManifest();
    manifest.channels[slug].state = "reviewing";
    manifest.channels[slug].syncedAt = now();
    await writeManifest(manifest);
    state = "reviewing";
  }

  return {
    slug,
    opened: true,
    changed: files.length > 0,
    articleChanged,
    interactiveChanged,
    strategy,
    backup,
    commit: commitHash,
    pending,
    state,
  };
}

export async function saveArticle(slug, markdown) {
  const channel = await getChannel(slug);
  const normalized = normalizeBlogMarkdown(markdown, channel);
  validateMarkdown(normalized);
  if (!(await isOpen(slug))) await openChannel(slug);
  await fs.writeFile(articlePathIn(worktreePath(slug), slug), normalized);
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

export async function setChannelModel(slug, model) {
  const channel = await getChannel(slug);
  const value = String(model ?? "").trim();
  if (value) {
    const models = await listReviewModels();
    if (!models.includes(value)) throw new Error(`未知模型: ${value}`);
  }
  const manifest = await readManifest();
  manifest.channels[channel.slug].model = value || null;
  await writeManifest(manifest);
  return manifest.channels[channel.slug];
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
  if (state === "published") {
    // 归档在 detached 子进程里跑：杀进程、搬几十 MB 日志都不能拖住发布本身
    try {
      // 调用者会话 id 必须在这里算：detached 子进程的祖先链不经过 qodercli
      const { scheduleArchive, callerSessionId } = await import("./archive.mjs");
      scheduleArchive(slug, { excludeSessionId: callerSessionId() }).catch((error) =>
        console.error(`[archive] ${slug}: ${error.message}`),
      );
    } catch (error) {
      console.error(`[archive] ${slug}: ${error.message}`);
    }
  }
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

export async function startAgentRun(slug, model) {
  let channel = await getChannel(slug);
  if (!(await isOpen(slug))) throw new Error(`通道尚未打开: ${slug}`);
  if (["merged", "published"].includes(channel.state)) {
    throw new Error("已合并或已发布的通道不再启动改稿");
  }
  if (model !== undefined) channel = await setChannelModel(slug, model);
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
    model: channel.model ?? null,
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
