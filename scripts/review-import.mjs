#!/usr/bin/env node
import { importChannels, listChannels, STATE_LABEL } from "../review/core.mjs";

const result = await importChannels();
console.log(`imported ${result.imported} / ${result.total} channels`);

const channels = await listChannels();
const byState = channels.reduce((acc, c) => {
  acc[c.state] = (acc[c.state] ?? 0) + 1;
  return acc;
}, {});
console.log(
  Object.entries(byState)
    .map(([state, count]) => `${STATE_LABEL[state] ?? state}: ${count}`)
    .join(" · "),
);
console.log(`sources: .review/sources, manifest: .review/channels.json`);

const open = result.synced ?? [];
if (open.length) {
  const changed = open.filter((s) => s.changed);
  const failed = open.filter((s) => s.error);
  console.log(
    `worktree 同步: ${open.length} 个已打开通道，${changed.length} 个有更新，${failed.length} 个失败`,
  );
  for (const s of changed) {
    const note = s.commit ?? (s.pending ? "已写入 worktree，未提交" : "已更新，无新提交");
    console.log(`  ${s.slug}: ${note}`);
  }
  for (const s of failed) console.log(`  ${s.slug}: 未同步 — ${s.error}`);
}
