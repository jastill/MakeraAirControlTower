import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { App } from './app.ts';
import { serve } from './http.ts';
import { mcpServer } from './mcp.ts';

export const PORT = +(process.env.AIRTOWER_PORT ?? 4319);
const here = dirname(fileURLToPath(import.meta.url));
const data = () => process.env.AIRTOWER_DATA ?? (platform() === 'darwin' ? join(homedir(), 'Library/Application Support/Airtower') : platform() === 'win32' ? join(process.env.APPDATA ?? homedir(), 'Airtower') : join(homedir(), '.airtower'));

/** Start the app. Used by the desktop window and by the command line. */
export async function start(port = PORT) {
  const app = new App(data(), { worker: join(here, 'worker.mjs'), fonts: join(here, 'fonts'), occt: join(here, 'occt-import-js.wasm') });
  try { return { app, ...(await serve(app, join(here, 'ui'), port)) }; } catch (e) { app.close(); throw e; }
}

/** MCP over standard input and output, for assistants that launch a command. It talks to the running app. */
async function stdio() {
  const url = `http://127.0.0.1:${PORT}`;
  const up = async () => { try { return (await (await fetch(`${url}/health`)).json()).app === 'airtower'; } catch { return false; } };
  const s = mcpServer(async (name, input) => {
    if (!(await up())) throw new Error('Airtower is not open. Ask the person to open the Airtower app, then try again.');
    const r = await (await fetch(`${url}/assistant/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input ?? {}) })).json(); if (r.error) throw new Error(r.error); return r.ok;
  });
  await s.connect(new StdioServerTransport());
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('mcp')) await stdio();
  else { const s = await start(); if (process.argv.includes('--demo')) await s.app.connect('simulator'); console.log(`Airtower is running at ${s.url}`); process.on('SIGINT', () => { s.close(); s.app.close(); process.exit(0); }); }
}
