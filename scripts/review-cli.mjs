#!/usr/bin/env node
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import {
  ROOT,
  STATE_LABEL,
  channelStatus,
  commitChannel,
  getChannel,
  listChannels,
  mergeChannel,
  openChannel,
  pendingFeedback,
  readArticle,
  resolveFeedback,
  saveArticle,
  setState,
  syncChannel,
  worktreePath,
} from "../review/core.mjs";

const exec = promisify(execFile);
const [cmd, ...args] = process.argv.slice(2);

function usage() {
  console.log(`用法: node scripts/review-cli.mjs <command> [args]

  list                    列出全部通道
  pending                 输出未解决反馈（JSON）
  status <slug>           通道详情（JSON）
  open <slug>             创建 review/<slug> 分支与 worktree
  where <slug>            打印 worktree / 文章路径
  save <slug> <file|->    用文件或 stdin 覆盖文章（自动提交）
  sync <slug>            把 .review/sources 的改动三方合并进 worktree
  commit <slug> [msg]     提交 worktree 中的现有改动
  reply <slug> <text>     以 agent 身份追加通道消息
  resolve <slug> <id>     标记反馈已解决
  state <slug> <state>    pending|reviewing|changes_requested|approved|merged|published
  merge <slug>            合并到 main 并执行 pnpm build（不 push）
  archive <slug> [--dry-run] [--force]
                         归档已发布文章的 qodercli 会话到 articles/.history/<slug>/，并关闭其进程与 tmux 窗口
  archive --published [--dry-run]
                         扫描全部 published 通道，归档尚未完成或会话仍存活的`);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  if (cmd === "archive") {
    const { archiveArticle, archivePublished } = await import("../review/archive.mjs");
    const flags = args.filter((a) => a.startsWith("--"));
    const opts = { dryRun: flags.includes("--dry-run"), force: flags.includes("--force") };
    const results = flags.includes("--published")
      ? await archivePublished(opts)
      : [await archiveArticle(args.find((a) => !a.startsWith("--")), opts)];
    console.log(JSON.stringify(results, null, 2));
    const softFailure = results.some(
      (r) => r.error || (r.warnings?.length && !r.killed?.length && !r.skipped),
    );
    if (softFailure) process.exitCode = 2;
    return;
  }

  if (!cmd || cmd === "-h" || cmd === "--help") return usage();

  if (cmd === "list") {
    const channels = await listChannels();
    for (const c of channels) {
      const opened = c.opened ? (c.dirty ? "dirty" : "open") : "closed";
      console.log(
        [
          c.state.padEnd(18),
          STATE_LABEL[c.state] ?? c.state,
          `[${opened}]`,
          `未解决:${c.unresolved}`,
          c.slug,
          `— ${c.title}`,
        ].join("  "),
      );
    }
    return;
  }

  if (cmd === "pending") {
    console.log(JSON.stringify(await pendingFeedback(), null, 2));
    return;
  }

  if (cmd === "status") {
    console.log(JSON.stringify(await channelStatus(args[0]), null, 2));
    return;
  }

  if (cmd === "open") {
    console.log(JSON.stringify(await openChannel(args[0]), null, 2));
    return;
  }

  if (cmd === "where") {
    const slug = args[0];
    await getChannel(slug);
    console.log(`worktree: ${worktreePath(slug)}`);
    console.log(`article:  ${worktreePath(slug)}/src/content/posts/${slug}.md`);
    return;
  }

  if (cmd === "save") {
    const [slug, file] = args;
    const markdown = file === "-" ? await readStdin() : await fs.readFile(file, "utf8");
    console.log(JSON.stringify(await saveArticle(slug, markdown), null, 2));
    return;
  }

  if (cmd === "sync") {
    console.log(JSON.stringify(await syncChannel(args[0]), null, 2));
    return;
  }

  if (cmd === "commit") {
    const [slug, ...message] = args;
    console.log(JSON.stringify(await commitChannel(slug, message.join(" ")), null, 2));
    return;
  }

  if (cmd === "reply") {
    const [slug, ...text] = args;
    const { appendFeedback } = await import("../review/core.mjs");
    console.log(JSON.stringify(await appendFeedback(slug, { role: "agent", body: text.join(" ") }), null, 2));
    return;
  }

  if (cmd === "resolve") {
    console.log(JSON.stringify(await resolveFeedback(args[0], args[1]), null, 2));
    return;
  }

  if (cmd === "state") {
    console.log(JSON.stringify(await setState(args[0], args[1]), null, 2));
    return;
  }

  if (cmd === "merge") {
    const slug = args[0];
    const result = await mergeChannel(slug);
    console.log(`merged ${slug} at ${result.commit}`);
    console.log("running pnpm build ...");
    try {
      await exec("pnpm", ["build"], { cwd: ROOT, maxBuffer: 32 * 1024 * 1024 });
      console.log("build OK");
    } catch (error) {
      console.error("build FAILED — main 已合并，未自动回滚");
      console.error(error.stdout ?? error.message);
      process.exitCode = 2;
    }
    return;
  }

  if (cmd === "show") {
    const { markdown } = await readArticle(args[0]);
    console.log(markdown);
    return;
  }

  usage();
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
