// Model Context Protocol server on stdio. The tools run the CLI commands, so both behave the same.
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type Context, run } from "./app.ts";
import { VERSION } from "./version.ts";

const MODERN = "2026-07-28";
const HANDSHAKE = ["2025-11-25", "2025-06-18"];
const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const SERVER = { name: "tasmota-cli", version: VERSION };

type Json = Record<string, unknown>;

export interface ServeOptions {
  backupDir: string | undefined;
  timeout: string;
}

const strings = (description: string) => ({
  type: "array",
  items: { type: "string" },
  minItems: 1,
  description,
});
const SELECTION = {
  hosts: strings("Private IPv4 addresses of the devices; without it the network is searched"),
  exclude: strings("Addresses to skip"),
  subnet: {
    type: "string",
    description: "Private network such as 192.168.1.0/24; default: the network of this machine",
  },
};
const schema = (properties: Json, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

interface Tool {
  name: string;
  description: string;
  inputSchema: ReturnType<typeof schema>;
  annotations: Record<string, boolean>;
}

export const TOOLS: Tool[] = [
  {
    name: "scan",
    description:
      "Find Tasmota devices on the local network and read voltage (V), current (A), power (W) and energy (kWh). Changes nothing.",
    inputSchema: schema(SELECTION),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "calibrate",
    description:
      "Calibrate the energy readings of Tasmota devices. By default a dry run; set dry_run to false only when the user wants the devices changed. A backup is written first. Current and power need exactly one host and a value measured with a reference meter.",
    inputSchema: schema({
      ...SELECTION,
      voltage: {
        type: "number",
        minimum: 100,
        maximum: 260,
        description: "Volt, default 230 if neither current_ma nor power_w is given",
      },
      current_ma: { type: "number", minimum: 10, maximum: 20000, description: "Milliampere" },
      power_w: { type: "number", minimum: 1, maximum: 4000, description: "Watt" },
      frequency_hz: { type: "number", minimum: 45, maximum: 65, description: "Hertz" },
      channel: {
        type: "integer",
        minimum: 1,
        maximum: 2,
        description: "Channel of a two-channel device, needed for current and power there",
      },
      dry_run: { type: "boolean", description: "Default true" },
    }),
    annotations: { destructiveHint: true, openWorldHint: false },
  },
  {
    name: "list_backups",
    description: "List the backup files that restore accepts, oldest first.",
    inputSchema: schema({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "restore",
    description: "Write the calibration values of a backup back to the devices.",
    inputSchema: schema(
      {
        file: { type: "string", description: "A file name from list_backups" },
        hosts: SELECTION.hosts,
        exclude: SELECTION.exclude,
      },
      ["file"],
    ),
    annotations: { destructiveHint: true, openWorldHint: false },
  },
];

TOOLS.push(
  {
    name: "firmware",
    description:
      "Read firmware version, hardware and update address of Tasmota devices. Changes nothing.",
    inputSchema: schema(SELECTION),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "backup_config",
    description:
      "Save the configuration of Tasmota devices to files on this machine. The files hold Wi-Fi and MQTT passwords; their content is not returned.",
    inputSchema: schema(SELECTION),
    annotations: { destructiveHint: false, openWorldHint: false },
  },
  {
    name: "upgrade",
    description:
      "Install the firmware at each device's update address, which restarts it. By default a dry run; set dry_run to false only when the user wants these devices upgraded. The configuration is saved first.",
    inputSchema: schema(
      {
        hosts: strings("Private IPv4 addresses of the devices to upgrade"),
        dry_run: { type: "boolean", description: "Default true" },
      },
      ["hosts"],
    ),
    annotations: { destructiveHint: true, openWorldHint: true },
  },
);

class ToolError extends Error {}

/**
 * Agents may be steered by text they have read, and the device password goes to whoever asks for it.
 * So they can only name addresses of the local network.
 */
export function isLocalAddress(value: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d{1,5})?$/.exec(value);
  if (!match) return false;
  const [a = 0, b = 0, c = 0, d = 0] = match.slice(1).map(Number);
  if (Math.max(a, b, c, d) > 255) return false;
  return (
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  );
}

function selection(args: Json): string[] {
  const argv: string[] = [];
  for (const [key, flag] of [
    ["hosts", "--host"],
    ["exclude", "--exclude"],
  ] as const) {
    const list = args[key];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length === 0) {
      throw new ToolError(`${key} must be a non-empty list of addresses`);
    }
    for (const host of list) {
      if (typeof host !== "string" || !isLocalAddress(host)) {
        throw new ToolError(`${key}: ${host} is not a private IPv4 address`);
      }
      argv.push(`${flag}=${host}`);
    }
  }
  const { subnet } = args;
  if (subnet !== undefined) {
    if (typeof subnet !== "string" || !isLocalAddress(subnet.split("/")[0] ?? "")) {
      throw new ToolError("subnet must be a private network");
    }
    argv.push(`--subnet=${subnet}`);
  }
  return argv;
}

async function listBackups(dir: string): Promise<string[]> {
  const files = await readdir(dir).catch(() => []);
  return files.filter((file) => file.startsWith("voltage-") && file.endsWith(".json")).sort();
}

async function argumentsFor(name: string, args: Json, dir: string): Promise<string[]> {
  const known = Object.keys(TOOLS.find((tool) => tool.name === name)?.inputSchema.properties ?? {});
  const unknown = Object.keys(args).find((key) => !known.includes(key));
  if (unknown) throw new ToolError(`unknown argument: ${unknown}`);

  if (name === "scan") return ["scan", "--json", ...selection(args)];
  if (name === "firmware") return ["firmware", "--json", ...selection(args)];
  if (name === "backup_config") return ["backup-config", ...selection(args)];
  if (name === "upgrade") {
    if (args.hosts === undefined) throw new ToolError("hosts is required");
    const dry = args.dry_run === false ? [] : ["--dry-run"];
    return ["upgrade", ...selection(args), ...dry];
  }
  if (name === "restore") {
    const { file } = args;
    if (typeof file !== "string" || !(await listBackups(dir)).includes(file)) {
      throw new ToolError("file must be a name returned by list_backups");
    }
    return ["restore", join(dir, file), ...selection(args)];
  }
  const argv = ["calibrate", ...selection(args)];
  if (args.dry_run !== false) argv.push("--dry-run");
  for (const [key, flag] of [
    ["voltage", "--voltage"],
    ["current_ma", "--current"],
    ["power_w", "--power"],
    ["frequency_hz", "--frequency"],
    ["channel", "--channel"],
  ] as const) {
    const value = args[key];
    if (value === undefined) continue;
    if (typeof value !== "number") throw new ToolError(`${key} must be a number`);
    argv.push(`${flag}=${value}`);
  }
  return argv;
}

async function callTool(name: string, args: Json, context: Context, options: ServeOptions) {
  const dir = options.backupDir ?? join(homedir(), ".tasmota-cli", "backups");
  const answer = (text: string, isError: boolean, structured?: unknown) => ({
    content: [{ type: "text", text }],
    ...(structured === undefined ? {} : { structuredContent: structured }),
    isError,
  });
  try {
    if (name === "list_backups") {
      const files = await listBackups(dir);
      return answer(files.join("\n") || "no backups", false, { files });
    }
    const argv = await argumentsFor(name, args, dir);
    const lines: string[] = [];
    const code = await run([...argv, `--backup-dir=${dir}`, `--timeout=${options.timeout}`], {
      ...context,
      log: (line) => lines.push(line),
    });
    const text = lines.join("\n");
    // A scan with unreachable hosts still has a result.
    if ((name === "scan" || name === "firmware") && code < 2) {
      return answer(text, false, JSON.parse(text));
    }
    return answer(text, code !== 0);
  } catch (error) {
    if (error instanceof ToolError) return answer(error.message, true);
    throw error;
  }
}

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, text: string, data?: unknown) {
    super(text);
    this.code = code;
    this.data = data;
  }
}

/** Result of one request. Clients speak either the handshake protocol or the stateless one. */
async function handle(method: string, params: Json, context: Context, options: ServeOptions) {
  const meta = isObject(params._meta) ? params._meta : {};
  const version = meta[META_VERSION];
  const modern = version !== undefined;
  if (modern && version !== MODERN) {
    throw new RpcError(-32022, "Unsupported protocol version", {
      supported: [MODERN, ...HANDSHAKE],
      requested: version,
    });
  }
  const wrap = (result: Json, cacheable = false) =>
    modern
      ? {
          resultType: "complete",
          ...(cacheable ? { ttlMs: 0, cacheScope: "private" } : {}),
          ...result,
          _meta: { "io.modelcontextprotocol/serverInfo": SERVER },
        }
      : result;
  const capabilities = { tools: {} };

  if (method === "server/discover" && modern) {
    return wrap({ supportedVersions: [MODERN, ...HANDSHAKE], capabilities }, true);
  }
  if (method === "initialize" && !modern) {
    const wanted = HANDSHAKE.find((known) => known === params.protocolVersion);
    return { protocolVersion: wanted ?? HANDSHAKE[0], capabilities, serverInfo: SERVER };
  }
  if (method === "ping" && !modern) return {};
  if (method === "tools/list") return wrap({ tools: TOOLS }, true);
  if (method === "tools/call") {
    const { name, arguments: args = {} } = params;
    if (!TOOLS.some((tool) => tool.name === name) || !isObject(args)) {
      throw new RpcError(-32602, `Unknown tool or invalid arguments: ${name}`);
    }
    return wrap(await callTool(name as string, args, context, options));
  }
  throw new RpcError(-32601, `Method not found: ${method}`);
}

/** Answers one line of input; undefined for notifications. */
async function reply(line: string, context: Context, options: ServeOptions) {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } };
  }
  if (!isObject(message) || typeof message.method !== "string") {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } };
  }
  const { id, method, params } = message;
  if (id === undefined) return undefined;
  try {
    const result = await handle(method, isObject(params) ? params : {}, context, options);
    return { jsonrpc: "2.0", id, result };
  } catch (error) {
    const { code, data } = error instanceof RpcError ? error : { code: -32603, data: undefined };
    const text = error instanceof Error ? error.message : `${error}`;
    return { jsonrpc: "2.0", id, error: { code, message: text, data } };
  }
}

/** Serves requests until the input ends, one at a time so that two calibrations never overlap. */
export async function serve(context: Context, options: ServeOptions): Promise<void> {
  const output = context.output ?? process.stdout;
  const lines = createInterface({ input: context.input ?? process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    const response = await reply(line, context, options);
    if (response) output.write(`${JSON.stringify(response)}\n`);
  }
}
