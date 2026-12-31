import { execFileSync } from 'node:child_process';
/** The server tests run the real built files. */
export default () => { if (process.env.SKIP_BUILD) return; execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' }); };
