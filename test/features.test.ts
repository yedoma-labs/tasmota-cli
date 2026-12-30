// Load calibration, JSON output and the MCP server, run against the TypeScript sources and, when
// TASMOTA_CLI_BIN is set, against the Blood binary too, so that both behave the same.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { fakeTasmota } from "./fake-tasmota.ts";

const bin = process.env.TASMOTA_CLI_BIN && resolve(process.env.TASMOTA_CLI_BIN);
const targets = [
  { label: "typescript", file: process.execPath, prefix: [resolve("src/cli.ts")] },
  ...(bin ? [{ label: "blood", file: bin, prefix: [] as string[] }] : []),
];

for (const target of targets) {
  const run = (args: string[], input = "", env: NodeJS.ProcessEnv = {}) =>
    new Promise<{ code: number; stdout: string; output: string }>((done) => {
      const options = { env: { ...process.env, ...env }, timeout: 120_000 };
      const child = execFile(
        target.file,
        [...target.prefix, ...args],
        options,
        (error, stdout, stderr) => {
          const code = error ? Number(error.code ?? -1) : 0;
          done({ code, stdout, output: stdout + stderr });
        },
      );
      // A command that does not read its input may be gone before it is closed (EPIPE).
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    });

  const tempDir = async (t: TestContext) => {
    const dir = await mkdtemp(join(tmpdir(), "tasmota-cli-features-"));
    t.after(() => rm(dir, { recursive: true }));
    return dir;
  };

  /** Sends the requests to `mcp` and returns the responses by id. */
  const mcp = async (dir: string, requests: object[], env: NodeJS.ProcessEnv = {}) => {
    const input = requests.map((r) => `${JSON.stringify({ jsonrpc: "2.0", ...r })}\n`).join("");
    const { code, stdout, output } = await run(["mcp", "--backup-dir", dir], input, env);
    assert.equal(code, 0, output);
    // Every line on standard output must be a protocol message.
    const messages = stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return new Map(messages.map((message) => [message.id, message]));
  };

  const hello = [
    {
      id: "hello",
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    },
    { method: "notifications/initialized" },
  ];
  const call = (id: number, name: string, args: object) => ({
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const textOf = (response: { result: { content: { text: string }[] } }): string =>
    response.result.content[0]?.text ?? "";

  test(`${target.label}: --version and mcp report the same version`, async (t) => {
    // The release build sets EXPECTED_VERSION to the version it has written into the sources.
    const expected = process.env.EXPECTED_VERSION || "0.0.0-development";
    const { code, stdout, output } = await run(["--version"]);
    assert.equal(code, 0, output);
    assert.equal(stdout.trim(), `tasmota-cli ${expected}`);
    const replies = await mcp(await tempDir(t), hello);
    assert.equal(replies.get("hello").result.serverInfo.version, expected);
  });

  test(`${target.label}: scan --json prints devices and readings`, async (t) => {
    const plug = await fakeTasmota(t, { current: 0.2, power: 40 });
    const { code, stdout, output } = await run(["scan", "--json", "--host", plug.host]);
    assert.equal(code, 0, output);
    const [device] = JSON.parse(stdout).devices;
    assert.equal(device.host, plug.host);
    assert.equal(device.voltage, 34);
    assert.equal(device.current, 0.2);
    assert.equal(device.power, 40);
    assert.equal(device.total, 12.5);
  });

  test(`${target.label}: current and power are calibrated, backed up and restored`, async (t) => {
    const dir = await tempDir(t);
    const plug = await fakeTasmota(t, { current: 0.2, power: 40 });
    const args = ["--host", plug.host, "--backup-dir", dir];
    const done = await run(["calibrate", "--current", "250", "--power", "57", ...args]);
    assert.equal(done.code, 0, done.output);
    assert.match(done.output, /0\.2 A -> 0\.25 A \(CurrentCal 3000 -> 3750\)/);
    assert.match(done.output, /40 W -> 57 W \(PowerCal 12000 -> 17100\)/);
    assert.equal(plug.state.voltageCal, 220, "the voltage stays without --voltage");

    const [file = ""] = await readdir(dir);
    const [entry] = JSON.parse(await readFile(join(dir, file), "utf8"));
    assert.equal(entry.currentCal, 3000);
    assert.equal(entry.powerCal, 12000);

    const back = await run(["restore", join(dir, file), ...args]);
    assert.equal(back.code, 0, back.output);
    assert.deepEqual(plug.state, { voltageCal: 220, currentCal: 3000, powerCal: 12000 });
  });

  test(`${target.label}: backups from earlier versions are still restored`, async (t) => {
    const dir = await tempDir(t);
    const plug = await fakeTasmota(t, { voltageCal: 1488 });
    const file = join(dir, "old.json");
    const entry = { host: plug.host, name: "Lamp", mac: "02:00:00:00:00:01", voltageCal: 220 };
    await writeFile(file, JSON.stringify([entry]));
    const { code, output } = await run(["restore", file]);
    assert.equal(code, 0, output);
    assert.equal(plug.state.voltageCal, 220);
    assert.deepEqual(
      plug.commands.filter((c) => c.startsWith("PowerCal")),
      [],
    );
  });

  test(`${target.label}: load calibration needs one host and a load`, async (t) => {
    const dir = await tempDir(t);
    const plug = await fakeTasmota(t);
    const other = await fakeTasmota(t);
    const two = ["--host", plug.host, "--host", other.host];
    const many = await run(["calibrate", "--power", "60", ...two]);
    assert.equal(many.code, 2, many.output);
    assert.match(many.output, /exactly one --host/);
    const idle = await run([
      "calibrate",
      "--power",
      "60",
      "--host",
      plug.host,
      "--backup-dir",
      dir,
    ]);
    assert.equal(idle.code, 1, idle.output);
    assert.match(idle.output, /measures no power \(0 W\)/);
    assert.ok(!plug.commands.some((c) => c.startsWith("PowerSet")));
  });

  test(`${target.label}: mcp lists its tools and scans`, async (t) => {
    const dir = await tempDir(t);
    const plug = await fakeTasmota(t, { current: 0.2, power: 40 });
    const replies = await mcp(dir, [
      ...hello,
      { id: 1, method: "tools/list" },
      call(2, "scan", { hosts: [plug.host] }),
      { id: 3, method: "no/such" },
      { id: 4, method: "ping" },
    ]);
    assert.equal(replies.get("hello").result.protocolVersion, "2025-06-18");
    assert.equal(replies.get("hello").result.serverInfo.name, "tasmota-cli");
    const names = replies.get(1).result.tools.map((tool: { name: string }) => tool.name);
    assert.deepEqual(names.sort(), ["calibrate", "list_backups", "restore", "scan"]);
    assert.equal(replies.get(2).result.structuredContent.devices[0].power, 40);
    assert.equal(replies.get(3).error.code, -32601);
    assert.deepEqual(replies.get(4).result, {});
  });

  test(`${target.label}: mcp speaks the stateless protocol`, async (t) => {
    const dir = await tempDir(t);
    const meta = {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    };
    const replies = await mcp(dir, [
      { id: 1, method: "server/discover", params: meta },
      { id: 2, method: "tools/list", params: meta },
    ]);
    assert.ok(replies.get(1).result.supportedVersions.includes("2026-07-28"));
    assert.equal(replies.get(2).result.tools.length, 4);
    assert.equal(replies.get(2).result.resultType, "complete");
  });

  test(`${target.label}: mcp changes devices only when told to`, async (t) => {
    const dir = await tempDir(t);
    const plug = await fakeTasmota(t);
    const dry = await mcp(dir, [...hello, call(1, "calibrate", { hosts: [plug.host] })]);
    assert.match(textOf(dry.get(1)), /Dry run: 1 device/);
    assert.equal(plug.state.voltageCal, 220);
    assert.deepEqual(await readdir(dir), []);

    const real = await mcp(dir, [
      ...hello,
      call(1, "calibrate", { hosts: [plug.host], dry_run: false }),
      call(2, "list_backups", {}),
    ]);
    assert.notEqual(real.get(1).result.isError, true, textOf(real.get(1)));
    assert.equal(plug.state.voltageCal, 1488);
    const [file] = real.get(2).result.structuredContent.files;

    const back = await mcp(dir, [...hello, call(1, "restore", { file })]);
    assert.notEqual(back.get(1).result.isError, true, textOf(back.get(1)));
    assert.equal(plug.state.voltageCal, 220);
  });

  test(`${target.label}: mcp refuses foreign addresses and files`, async (t) => {
    const dir = await tempDir(t);
    const replies = await mcp(
      dir,
      [
        ...hello,
        call(1, "scan", { hosts: ["203.0.113.7"] }),
        call(2, "scan", { hosts: ["example.com"] }),
        call(3, "scan", { subnet: "8.8.8.0/24" }),
        call(4, "calibrate", { hosts: [] }),
        call(5, "restore", { file: "../../etc/passwd" }),
        call(6, "scan", { password: "x" }),
      ],
      { TASMOTA_PASSWORD: "secret" },
    );
    for (const id of [1, 2, 3, 4, 5, 6]) {
      assert.equal(
        replies.get(id).result.isError,
        true,
        `request ${id}: ${textOf(replies.get(id))}`,
      );
    }
  });
}
