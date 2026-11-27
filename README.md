<div align="center">

# ASTRA

**A black-hole star-chart blog. Static, pre-rendered, built with Astro and Three.js.**

[![Live](https://img.shields.io/badge/live-ginkoastra.github.io-22c55e?logo=firefox&logoColor=white)](https://ginkoastra.github.io)
[![Astro](https://img.shields.io/badge/Astro-7.x-8B5CF6?logo=astro&logoColor=white)](https://astro.build)
[![Three.js](https://img.shields.io/badge/Three.js-0.186-000000?logo=threedotjs&logoColor=white)](https://threejs.org)
[![KaTeX](https://img.shields.io/badge/Math-KaTeX-1F2328?logo=latex&logoColor=white)](https://katex.org)
[![Deploy](https://img.shields.io/badge/deploy-GitHub%20Actions-181717?logo=githubactions&logoColor=white)](.github/workflows/deploy.yml)

</div>

---

The home page is the scene. A black hole event horizon sits at the center as the archive core: whatever falls in is never lost. Three zodiac constellations orbit it in phase lock, each one a content section, while a stream of symbols lights up new stars one at a time. Click a constellation and the whole field spirals into the horizon, then lands on that section.

| Area | Detail |
| --- | --- |
| Rendering | Astro static output, every page pre-rendered at build time, zero client JS unless a page asks for it |
| Scene | Hand-written Three.js engine (`src/scene/`), no React, no wrapper library |
| Sections | Sagittarius for open-source deep dives, Libra for math notes, Aries for tech notes |
| Writing | Markdown with YAML frontmatter, `$...$` math via KaTeX, build-time syntax highlighting |
| Review | A local review console with per-article channels, worktrees and an agent feedback loop |
| Deploy | Push to `main`, GitHub Actions builds and publishes to GitHub Pages |

## Quick start

```bash
pnpm install
pnpm dev          # http://localhost:4321
pnpm build        # static site in dist/
pnpm preview      # serve the build output
```

Node 22.22+ and pnpm 7+ are required by Astro 7. Everything runs locally; no services or API keys.

## Project layout

```
src/
  config/site.ts          Single source of truth: site name, nav, footer, sections
  content.config.ts       Posts collection with Zod-validated frontmatter
  content/posts/*.md      Articles
  data/about.md           About page
  layouts/                BaseLayout.astro
  components/             PostCard, SectionHead, BlackHoleScene
  pages/                  index, [section], post/[slug], about, review
  scene/                  scene3d.js (engine) and boot.js
  scripts/                Theme toggle, page transitions, list filters
  lib/                    Shared helpers
  styles/global.css       Design tokens and base styles
public/                   Copied verbatim (site icons, interactive pages, .nojekyll)
review/                   Review console: channels, worktrees, merge logic
scripts/                  review-import, review-cli, review-run-agent
markdown.config.mjs       Remark/rehype pipeline, :::interactive blocks
astro.config.mjs          SITE_URL and base path
.github/workflows/        deploy.yml: push to main -> Pages
```

## Writing

### Posts

Add a `.md` file to `src/content/posts/`. Required frontmatter:

```yaml
---
title: Post title
date: 2026-01-01
category: tech        # project | tech | math
tags: [tag-a, tag-b]
summary: One or two sentences shown on cards.
---
```

Math uses `$...$` inline and `$$...$$` display blocks. Code highlighting happens at build time.

### Images

Keep images next to the post, prefixed with the slug (`my-post-chart.png`), and reference them relatively:

```markdown
![Description](./my-post-chart.png)
```

The build pipeline converts them to WebP, content-hashes the filename, injects width and height to avoid layout shift, and lazy-loads them. Do not put article images in `public/` or use absolute paths: project pages are served under a base path and the links break. `public/` is only for site-wide assets that need no processing.

### Interactive pages

Set `interactive: true` in frontmatter and place a marker on its own line:

```markdown
:::interactive              # embed the whole interactive.html
:::interactive calc-card    # embed only the block with id="calc-card"
```

The page lives at `public/interactive/<slug>.html`. It is inlined as an iframe whose height adapts to its content, with an "open full screen" link in the title bar.

### Site config

Navigation, footer, status bar and the home-page star field are all generated from `src/config/site.ts`. To add a section, add an entry to `CATEGORY` there; routes and list pages follow automatically. Then register the matching constellation and symbol list in `src/scene/scene3d.js` (maintenance notes are inline).

## Review console

Articles that come from external drafts go through a local review console. Each article is a channel with its own feedback thread; a `review/<slug>` branch and worktree are created only when review actually starts, under `../Blog-review/worktrees/` so Vite does not restart on every save.

```bash
pnpm review:import           # import or refresh channels (idempotent, keeps state)
pnpm dev --port 4321         # open http://localhost:4321/review
```

The console exists only under `astro dev`. `pnpm build` never emits `/review`.

| Command | What it does |
| --- | --- |
| `pnpm review list` | List every channel and its state |
| `pnpm review pending` | Print unresolved feedback as JSON |
| `pnpm review status <slug>` | Channel details as JSON |
| `pnpm review open <slug>` | Create the `review/<slug>` branch and worktree |
| `pnpm review where <slug>` | Print worktree and article paths |
| `pnpm review save <slug> <file\|->` | Overwrite the article from a file or stdin, auto-commits |
| `pnpm review sync <slug>` | Three-way merge edits from `.review/sources` into the worktree |
| `pnpm review commit <slug> [msg]` | Commit current worktree changes |
| `pnpm review reply <slug> <text>` | Append a channel message as the agent |
| `pnpm review resolve <slug> <id>` | Mark a feedback item as resolved |
| `pnpm review state <slug> <state>` | `pending` `reviewing` `changes_requested` `approved` `merged` `published` |
| `pnpm review merge <slug>` | Merge into `main` and run `pnpm build`. Never pushes. |

In the browser, selecting text in the article pre-fills it as a quote in the feedback box, and `Ctrl/⌘+S` in the editor saves and commits to `review/<slug>`. Pushing after a merge always requires a separate human confirmation.

`.review/` holds local state and is gitignored. Branch content is exactly two things: `src/content/posts/<slug>.md` and `public/interactive/<slug>.html`.

## Deployment

1. Repository **Settings -> Pages**: set Source to **GitHub Actions**.
2. Push to `main`. `deploy.yml` builds and publishes.
3. User pages (`<user>.github.io`) need no configuration. For project pages, `withastro/action` injects the base path automatically; override with `SITE_URL` if needed.
