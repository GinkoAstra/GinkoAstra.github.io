import path from "node:path";
import { unified } from "@astrojs/markdown-remark";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";

const MARKER_RE = /^:::interactive(?:\s+([a-z0-9-]+))?$/;
const BASE = (process.env.BASE_PATH || "/").replace(/\/+$/, "");

function embedInteractive(slug, block) {
  const page = `${BASE}/interactive/${slug}.html`;
  const href = block ? `${page}#${block}` : page;
  const data = block ? ` data-block="${block}"` : "";
  return [
    `<div class="post-interactive" data-slug="${slug}"${data}>`,
    `<div class="post-interactive-head"><span>INTERACTIVE / ${slug}${block ? ` / ${block}` : ""}</span>`,
    `<a href="${href}" target="_blank" rel="noopener">全屏打开 ▸</a></div>`,
    `<iframe class="post-interactive-frame" src="${page}"${data} title="交互版" loading="lazy"></iframe>`,
    `</div>`,
  ].join("");
}

// 把正文中的 :::interactive [块ID] 段落换成内嵌交互页；slug 取自当前 Markdown 文件名
function remarkInteractive() {
  return (tree, file) => {
    const slug = path.basename(String(file?.path ?? ""), ".md");
    if (!/^[a-z0-9-]+$/.test(slug)) return;

    const walk = (node) => {
      const children = node.children;
      if (!Array.isArray(children)) return;
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i];
        const text =
          child.type === "paragraph" && child.children?.length === 1 && child.children[0].type === "text"
            ? child.children[0].value.trim()
            : "";
        const match = text.match(MARKER_RE);
        if (match) {
          children[i] = { type: "html", value: embedInteractive(slug, match[1]) };
          continue;
        }
        walk(child);
      }
    };
    walk(tree);
  };
}

// Astro 正文与评审台共用同一套解析配置，避免两处渲染结果漂移
export const remarkPlugins = [remarkMath, remarkInteractive];
export const rehypePlugins = [rehypeKatex];
export const shikiConfig = { theme: "github-dark-default" };
export const processor = unified({ remarkPlugins, rehypePlugins });
