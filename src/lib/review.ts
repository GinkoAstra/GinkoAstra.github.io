import { createMarkdownProcessor, parseFrontmatter } from "@astrojs/markdown-remark";
import { remarkPlugins, rehypePlugins, shikiConfig } from "../../markdown.config.mjs";
import { existsSync } from "node:fs";
import {
  channelStatus,
  latestRun,
  listChannels,
  listReviewModels,
  readArticle,
  readFeedback,
  readRunLog,
  sourceInteractivePath,
} from "../../review/core.mjs";

const rendererPromise = createMarkdownProcessor({
  remarkPlugins,
  rehypePlugins,
  shikiConfig,
});

export async function loadHub() {
  const channels = await listChannels();
  const stats = channels.reduce(
    (acc: Record<string, number>, c) => {
      acc[c.state] = (acc[c.state] ?? 0) + 1;
      acc.unresolved += c.unresolved;
      return acc;
    },
    { unresolved: 0 } as Record<string, number>,
  );
  return { channels, stats };
}

export async function loadArticlePage(slug: string) {
  const [status, article, feedback, run, runLog, models] = await Promise.all([
    channelStatus(slug),
    readArticle(slug),
    readFeedback(slug),
    latestRun(slug),
    readRunLog(slug, 60),
    listReviewModels(),
  ]);
  const parsed = parseFrontmatter(article.markdown, { frontmatter: "remove" });
  const renderer = await rendererPromise;
  const rendered = await renderer.render(parsed.content, {
    frontmatter: parsed.frontmatter,
    fileURL: new URL(`../content/posts/${slug}.md`, import.meta.url),
  });
  // 评审台没有 public/interactive 下的静态文件，内嵌 iframe 与全屏链接都走本地 API
  const apiBase = import.meta.env.BASE_URL.replace(/\/$/, "");
  const assetUrl = new RegExp(`(src|href)="[^"]*/interactive/${slug}\\.html(#[^"]*)?"`, "g");
  const html = rendered.code.replace(
    assetUrl,
    (_, attr: string, hash = "") => `${attr}="${apiBase}/api/review/interactive?slug=${slug}${hash}"`,
  );
  return {
    status,
    markdown: article.markdown,
    fromWorktree: article.fromWorktree,
    frontmatter: parsed.frontmatter,
    html,
    feedback,
    run,
    runLog,
    models,
    hasInteractive: existsSync(sourceInteractivePath(slug)),
  };
}
