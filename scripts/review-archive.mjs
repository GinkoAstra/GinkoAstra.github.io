#!/usr/bin/env node
// Detached worker spawned by scheduleArchive / `pnpm review:archive <slug>`.
import { archiveArticle } from "../review/archive.mjs";

const args = process.argv.slice(2);
const slug = args.find((a) => !a.startsWith("--"));
const excludeIdx = args.indexOf("--exclude-session");
const excludeSessionId = excludeIdx >= 0 ? args[excludeIdx + 1] : undefined;

const log = (label, payload) =>
  console.log(`[${new Date().toISOString()}] ${label} ${JSON.stringify(payload)}`);

if (!slug) {
  console.error("usage: review-archive.mjs <slug> [--exclude-session <id>]");
  process.exit(1);
}

try {
  const result = await archiveArticle(slug, {
    excludeSessionId: excludeSessionId === undefined ? undefined : excludeSessionId,
  });
  log("done", result);
  if (result.warnings?.length && !result.killed?.length) process.exitCode = 2;
} catch (error) {
  log("failed", { slug, error: error.message });
  process.exit(1);
}
