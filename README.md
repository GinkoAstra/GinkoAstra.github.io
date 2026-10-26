# ASTRA — 黑洞星图个人博客

科幻终端档案风格的静态博客:**Astro SSG + Three.js**,构建期全量预渲染,GitHub Actions 推送即部署到 Pages。

首页即场景:黑洞视界 = 永恒归档核心(落入的信息永不丢失),三座黄道星座(射手座=开源项目 / 天秤座=数学笔记 / 白羊座=技术分享)相位锁定公转,符号流逐颗点亮新星。点击星座 → 全场螺旋坠入视界 → 进入分区。

## 常用命令

```bash
pnpm install        # 安装依赖
pnpm dev        # 本地开发(热更新)
pnpm build      # 构建到 dist/
pnpm preview    # 预览构建产物
```

## 目录结构

```
├── src/
│   ├── config/site.ts        # 站点唯一事实来源:站名/标语/页脚/状态条/分区定义
│   ├── content.config.ts     # posts 内容集合(zod 校验 frontmatter)
│   ├── content/posts/*.md    # 文章(带 frontmatter)
│   ├── data/about.md         # 关于页
│   ├── layouts/BaseLayout.astro
│   ├── components/           # PostCard / SectionHead / BlackHoleScene
│   ├── pages/                # index / [section] / post/[slug] / about
│   ├── scene/scene3d.js      # 黑洞场景引擎(纯 three,与框架无关)
│   ├── scripts/              # 主题切换 / 转场 / 列表过滤
│   └── styles/global.css
├── public/                   # 原样复制的静态文件(.nojekyll)
├── astro.config.mjs          # SITE_URL / BASE_PATH 环境变量控制部署目标
└── .github/workflows/        # push main → 自动构建部署 Pages
```

## 写作与维护

- **新文章**:在 `src/content/posts/` 加 `.md`,frontmatter 必填 `title / date / category / tags / summary`(category ∈ project | tech | math),公式用 `$...$` / `$$...$$`,代码高亮构建期完成。
- **插图**:图片与文章同目录存放(命名带 slug 前缀,如 `my-post-chart.png`),正文用相对路径 `![说明](./my-post-chart.png)`。构建时自动转 WebP、内容哈希、注入宽高(无布局抖动)与懒加载。**不要**放 `public/` 或用绝对路径(项目页部署有 base 前缀会失效);`public/` 只放不需要处理的全站资产。
- **内嵌交互页**:frontmatter 设 `interactive: true`,正文单独一行写 `:::interactive` 嵌入整页,或 `:::interactive <element-id>` 只嵌 `interactive.html` 里该 id 的块(如 `:::interactive calc-card`);iframe 高度随内容自适应,标题栏附「全屏打开」链接。
- **改站点信息**:只改 `src/config/site.ts`(导航、页脚、状态条、首页节点全部由它生成)。
- **新分区**:`site.ts` 的 `CATEGORY` 加一条 → 导航/路由/列表页自动生成;再到 `src/scene/scene3d.js` 加对应星座组与符号列表(文件内有维护注释)。

## 本地评审工作流(review channels)

29 篇源码分析来自 `../Reseach/OpenSource/articles`。导入后每篇是一个评审通道,首次开始评审/保存时才创建 `review/<slug>` 分支与 worktree(放在仓库外 `../Blog-review/worktrees/`,避免 Vite 监听重启)。

```bash
pnpm review:import             # 从源目录导入/刷新 29 个通道(幂等,保留状态)
pnpm dev --port 4321           # 打开 http://localhost:4321/review
```

- 评审台只在 `astro dev` 存在;`pnpm build` 不生成 `/review` 页面。
- 右侧通道写入 `.review/feedback/<slug>.jsonl`;选中正文文字会自动填入引用。
- Markdown 编辑器 `Ctrl/⌘+S` 保存并自动提交到 `review/<slug>`。
- Agent 用 `pnpm review pending` 看未解决反馈,`pnpm review reply/resolve` 回写通道。
- 批准后由 Agent 执行 `pnpm review merge <slug>`(本地合并 + 构建);**push 必须再次人工确认**。

目录约定:`.review/` 是本地状态(gitignored);分支内容 = `src/content/posts/<slug>.md` + `public/interactive/<slug>.html`。

## 部署

1. 仓库 **Settings → Pages**:Source 选 **GitHub Actions**。
2. push 到 `main`,工作流自动构建部署。
3. 用户页(`<user>.github.io`)零配置;项目页仓库由 `withastro/action` 自动注入 `base` 路径。
