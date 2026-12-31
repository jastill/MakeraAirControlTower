import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ACTIONS } from './tools.ts';

const GUIDE = `Airtower turns designs into finished cuts on a Makera Carvera Air desktop CNC mill. The app window shows the person everything you do.
Work in this order: import_file or add_text, set_stock with the real stock size and material, place_design if the size is wrong, plan_job, simulate, view_result, then request_run.
Explain bit choices with the reasons in each step. Treat every error in the simulation as a stop. Sizes are millimetres.
You cannot start a cut. request_run shows a checklist that the person completes in the app window. Homing, moving, zeroing and bit changes need the person to switch on assistant movement in the app. Pausing and stopping always work.
Never tell the person that something is safe because the simulation passed. It does not know about clamps, or a wrong work zero.`;

/** An MCP server whose tools go through `call`, either straight into the app or over HTTP to a running one. */
export function mcpServer(call: (name: string, input: any) => Promise<any>): McpServer {
  const s = new McpServer({ name: 'airtower', version: '0.1.1' }, { instructions: GUIDE });
  for (const [name, a] of Object.entries(ACTIONS)) {
    if (a.ui) continue;
    s.registerTool(name, { title: a.title, description: a.about, inputSchema: a.input, annotations: { readOnlyHint: !!a.readOnly, destructiveHint: !!a.danger, openWorldHint: false } }, async (input: any) => {
      try { const r = await call(name, input); return r?.image ? { content: [{ type: 'image' as const, data: r.image, mimeType: 'image/png' }] } : { content: [{ type: 'text' as const, text: typeof r === 'string' ? r : JSON.stringify(r) }] }; }
      catch (e: any) { return { isError: true, content: [{ type: 'text' as const, text: String(e?.message ?? e) }] }; }
    });
  }
  return s;
}
