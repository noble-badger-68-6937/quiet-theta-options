// Sandbox entrypoint for predicted-options-all-week-01 (program/v1).
// The live bot runs on our own infrastructure (node/bot.mjs); this
// network-isolated entrypoint only copies the bind receipt
// PREDICTED.json from the repository root (/bot) to /output, byte for
// byte, so make.fun can verify the bound predicted.gg agent.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
copyFileSync(join(botDir, 'PREDICTED.json'),
  join(outputDir, 'PREDICTED.json'));
