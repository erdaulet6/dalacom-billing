import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolve } from 'node:path';
import { ROOT } from '../core/db.ts';

export interface ToolResult { ok: boolean; isError: boolean; data: Record<string, any> }

/** Поднимает настоящий MCP-сервер (stdio) отдельным процессом и подключается к нему официальным клиентом SDK. */
export async function connectMcp(opts: { dbFile?: string; name?: string; role?: string } = {}) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  if (opts.dbFile) env.DALACOM_DB = opts.dbFile;
  if (opts.role) env.DALACOM_MCP_ROLE = opts.role;
  env.NODE_NO_WARNINGS = '1';
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', resolve(ROOT, 'src/mcp/server.ts')],
    cwd: ROOT,
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: opts.name ?? 'dalacom-demo-agent', version: '1.0.0' });
  await client.connect(transport);

  async function call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as Array<{ type: string; text?: string }>)?.find((c) => c.type === 'text')?.text ?? '{}';
    let data: Record<string, any>;
    if (res.structuredContent) data = res.structuredContent as Record<string, any>;
    else { try { data = JSON.parse(text); } catch { data = { ok: false, error: { code: 'PROTOCOL_ERROR', message: text } }; } }
    return { ok: !res.isError && data.ok !== false, isError: !!res.isError, data };
  }

  return { client, call, close: () => client.close() };
}
