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
