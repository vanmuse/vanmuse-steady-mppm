// Vanmuse Steady MPPM - sandbox entrypoint.
// The make.fun sandbox is offline: this program only publishes the
// bind-by-receipt file that links the entry to the live predicted.gg agent.
// Live trading happens outside the sandbox in node/bot.mjs.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Validate the bind file before publishing it: a malformed receipt or a
// missing handle would fail the intake gates, so fail loudly here instead.
const source = join(botDir, 'PREDICTED.json');
const bind = JSON.parse(readFileSync(source, 'utf8'));
if (!bind.handle) throw new Error('PREDICTED.json: handle is missing');
if (!/^mf1:[a-z2-7]{40}$/.test(bind.order?.client_order_id ?? '')) {
  throw new Error('PREDICTED.json: bind nonce is malformed');
}
if (!bind.receipt?.signature) throw new Error('PREDICTED.json: receipt signature is missing');

// The grader runs this twice and expects byte-identical output, so the
// copy is verbatim: no re-serialisation, no timestamps, nothing appended.
mkdirSync(outputDir, { recursive: true });
copyFileSync(source, join(outputDir, 'PREDICTED.json'));
console.log(`PREDICTED.json copied to output for agent ${bind.handle}`);
