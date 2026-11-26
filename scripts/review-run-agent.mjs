#!/usr/bin/env node
// Headless review-agent runner: edits stay in the worktree, bookkeeping happens here.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import path from "node:path";
import {
  ROOT,
  RUNS_DIR,
  appendFeedback,
  getChannel,
  isOpen,
  readFeedback,
  resolveFeedback,
  setState,
  worktreePath,
} from "../review/core.mjs";

const exec = promisify(execFile);
const [slug, runId] = process.argv.slice(2);
const metaPath = path.join(RUNS_DIR, `${slug}.json`);
const articleRel = `src/content/posts/${slug}.md`;
const reportDir = path.resolve(ROOT, "../Reseach/OpenSource/reports");
const deaiSkillPath = path.join(ROOT, ".qoder/skills/deai-writing/SKILL.md");
const cli = process.env.QODERCLI || "qodercli";
const TIMEOUT_MS = 20 * 60 * 1000;

async function readMeta() {
  return JSON.parse(await fs.readFile(metaPath, "utf8"));
}

async function patchMeta(patch) {
  const meta = { ...(await readMeta()), ...patch };
  await fs.writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}

function stripAnsi(text) {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

async function readDeaiRules() {
  try {
    const text = await fs.readFile(deaiSkillPath, "utf8");
    return text.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
  } catch {
    return "";
  }
}

function buildPrompt({ channel, feedback, deai }) {
  const block = feedback.length
    ? feedback
        .map(
          (f) =>
            `- [${f.id}] 引用：「${f.quote || "（无）"}」\n  意见：${f.body}`,
        )
        .join("\n")
    : "（没有未解决反馈：请做一次自检，只修明显错误，不改结构。）";

  return `你是 review-agent，由 Blog 评审台的「完成评审」按钮以 headless 模式启动，处理通道 ${slug}。

文章标题：${channel.title}
唯一允许修改的文件：${articleRel}（位于当前 worktree）
只读参考：${channel.sourceDir}/（含 assets 复算脚本、interactive.html）
只读底稿：${reportDir}/DeepInfer-economics.md

未解决反馈：
${block}

反馈作用域：
- 引用只用于定位，不是修改边界。反馈说的是一类问题（「去掉营销词汇」「太啰嗦」「统一叫法」）时，在全文搜索同类表达，包括表头、表格说明列、小标题和参考资料注记，一起改。
- 只改引用那一句就算处理完，视为未完成；摘要要写清一共改了几处、覆盖了哪些区域。
- 反馈说「重复 / 主干不清 / 排版乱 / 前后反复」时，允许在本节内重排结构：先写一句本节主干，再决定需要几个 h3；每个 h3 只回答一个问题；合并或删除重复段落，同一组数字或结论只保留一处完整表述，其余改成指回前文。二级标题的数量、顺序和「代价与边界」结构不变；删除的重复内容如果后文已有完整版本，要在摘要里说明它落在哪一节。
- 除结构反馈外，表格的行列结构、数字、<sup> 引用标签不动，表头与说明列的措辞可以改；标题层级和数量不变，措辞可以改。

硬性约束：
0. 当前 worktree 内的 review-agent.md 可能仍是旧版本；以本提示词的路径与约束为准。
1. 这是 headless 运行，没有 Bash 权限。不要尝试 git、pnpm、review-cli；提交、回复与 resolve 由外层脚本完成。
2. 只编辑 ${articleRel}，不要动其他文件，不要动 interactive.html。
3. 保留 frontmatter、二级标题顺序、file:line 引用与「代价与边界」结构；反馈明确指向重复或结构时，可以增删三级标题、合并重复段落、调整本节段落顺序；表格行列、数字与公式不动；正文不写一级标题。
4. 公式用 $...$ / $$...$$；对比数据用 Markdown 表格。
5. 数字必须能在源目录或底稿里找到依据；查不到就写「待核」，不要编造。
6. 交互版已由博客模板以 iframe 嵌入；若反馈要求进一步内联，在摘要里说明需要 Astro 模板改动，不要把 HTML 复制进正文。
7. 处理完反馈后，按下面的「去 AI 味」规则把全文过一遍。只改散文；数字、file:line、<sup> 引用、表格、公式、frontmatter 与二级标题结构原样保留；反馈明确要求处理重复/结构时，可按第 3 条重排本节的三级标题与段落顺序；不新增事实、例子或亲身经历；「作者推断 / 第三方测算 / 待核」等证据标签保留。

去 AI 味规则（来自 .qoder/skills/deai-writing/SKILL.md）：

${deai || "（未找到 skill 文件，按最小规则执行：删掉「不是 X 而是 Y」式假对比、单句升华、强凑三段与起跑式铺垫，不用破折号串联句子，不新增事实。）"}

完成后用 200 字以内中文摘要说明：每条反馈怎么处理、哪些仍待核、文风改了哪几处；若做了结构重排，写出新的主干（各 h3）和删除/合并了哪些重复段落。`;
}

async function git(args, cwd) {
  return (await exec("git", args, { cwd, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
}

async function main() {
  const channel = await getChannel(slug);
  const wt = worktreePath(slug);
  if (!(await isOpen(slug))) throw new Error(`通道尚未打开: ${slug}`);

  const feedback = (await readFeedback(slug)).filter(
    (e) => e.role === "user" && !e.resolved,
  );
  const prompt = buildPrompt({ channel, feedback, deai: await readDeaiRules() });

  if (process.env.REVIEW_PRINT_PROMPT) {
    console.log(prompt);
    return;
  }

  const meta = await readMeta();
  await patchMeta({ status: "running", pid: process.pid });

  const log = createWriteStream(meta.logPath, { flags: "a" });
  log.write(
    `[run ${runId}] ${new Date().toISOString()} start · feedback=${feedback.length} · model=${meta.model ?? "cli-default"}\n`,
  );
  const args = [
    "-p",
    ...(meta.model ? ["--model", meta.model] : []),
    "--agent",
    "review-agent",
    "--permission-mode",
    "acceptEdits",
    "--tools",
    "Read",
    "Write",
    "Edit",
    "Grep",
    "Glob",
    "--add-dir",
    channel.sourceDir,
    "--add-dir",
    reportDir,
    "--",
    prompt,
  ];

  let out = "";
  const child = spawn(cli, args, { cwd: wt, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => {
    out += chunk.toString();
    if (out.length > 80_000) out = out.slice(-40_000);
    log.write(chunk);
  });
  child.stderr.on("data", (chunk) => log.write(chunk));

  const timer = setTimeout(() => {
    log.write(`\n[timeout] agent exceeded ${TIMEOUT_MS / 60000} min, terminating\n`);
    child.kill("SIGTERM");
  }, TIMEOUT_MS);

  const code = await new Promise((resolve) => {
    child.on("error", (error) => {
      out += `\n[spawn error] ${error.message}`;
      resolve(-1);
    });
    child.on("close", (exitCode) => resolve(exitCode ?? -1));
  });
  clearTimeout(timer);
  log.write(`\n[run ${runId}] exit=${code}\n`);
  log.end();

  let commit = null;
  let changed = [];
  let extras = [];
  let bookkeepingError = "";

  try {
    if (code === 0) {
      // Do not trim: porcelain status lines start with a space for unstaged edits.
      const status = (
        await exec("git", ["status", "--porcelain"], { cwd: wt, maxBuffer: 16 * 1024 * 1024 })
      ).stdout.trimEnd();
      if (status) {
        const paths = status
          .split("\n")
          .map((line) => line.slice(3).trim())
          .filter(Boolean);
        extras = paths.filter((p) => p !== articleRel);
        if (paths.includes(articleRel)) {
          await git(["add", articleRel], wt);
          const staged = await git(["diff", "--cached", "--name-only"], wt);
          if (staged) {
            const ids = feedback.map((f) => f.id.slice(0, 4)).join(",");
            await git(["commit", "-m", `review(${slug}): address feedback ${ids}`], wt);
            commit = await git(["rev-parse", "--short", "HEAD"], wt);
            changed = staged.split("\n").filter(Boolean);
          }
        }
      }
    }
  } catch (error) {
    bookkeepingError = error instanceof Error ? error.message : String(error);
  }

  const clean = stripAnsi(out).trim();
  const summary = [
    clean ? clean.slice(-1400) : "Agent 结束，没有输出摘要。",
    commit ? `\n\n分支提交：${commit}` : "\n\n分支没有新提交。",
    extras.length ? `\n忽略的非文章改动：${extras.join(", ")}` : "",
    bookkeepingError ? `\n提交失败：${bookkeepingError}` : "",
  ]
    .join("")
    .trim();

  await appendFeedback(slug, { role: "agent", body: summary });

  const nextState = commit && code === 0 ? "reviewing" : "changes_requested";
  if (commit && code === 0) {
    for (const entry of feedback) {
      try {
        await resolveFeedback(slug, entry.id);
      } catch {
        // keep going; the channel message still records the run
      }
    }
  }
  await setState(slug, nextState);

  await patchMeta({
    status: code === 0 ? "done" : "failed",
    endedAt: new Date().toISOString(),
    exitCode: code,
    commit,
    changed,
    message: summary.slice(0, 600),
  });
}

main().catch(async (error) => {
  try {
    await patchMeta({
      status: "failed",
      endedAt: new Date().toISOString(),
      message: error instanceof Error ? error.message : String(error),
    });
  } catch {
    // nothing else to do
  }
  console.error(error);
  process.exitCode = 1;
});
