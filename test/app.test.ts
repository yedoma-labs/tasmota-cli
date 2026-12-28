import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { run } from "../src/app.ts";
import { fakeTasmota } from "./fake-tasmota.ts";

const verify = { attempts: 2, intervalMs: 1, tolerance: 0.03 };

async function setup(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const dir = await mkdtemp(join(tmpdir(), "tasmota-tools-"));
  t.after(() => rm(dir, { recursive: true }));
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  return {
    dir,
    output: () => lines.join("\n"),
    cli: (...args: string[]) => run([...args, "--backup-dir", dir], { log, env, verify }),
  };
}

test("scan shows devices and changes nothing", async (t) => {
  const { cli, output } = await setup(t);
  const plug = await fakeTasmota(t);
  const strip = await fakeTasmota(t, { name: "Strip", voltage: null });
  assert.equal(await cli("scan", "--host", plug.host, "--host", strip.host), 0);
  assert.match(output(), /Lamp {2}16\.1\.0 {2}34 V/);
  assert.match(output(), /Strip .*no energy metering/);
  assert.deepEqual(plug.commands, ["Status 0"]);
});

test("calibrate sets the voltage, skips devices without metering and restores", async (t) => {
  const { cli, dir, output } = await setup(t);
  const plug = await fakeTasmota(t);
  const strip = await fakeTasmota(t, { name: "Strip", voltage: null });
  assert.equal(await cli("calibrate", "--host", plug.host, "--host", strip.host), 0);
  assert.equal(plug.state.voltageCal, 1488);
  assert.match(output(), /Lamp: 34 V -> 230 V \(VoltageCal 220 -> 1488\)/);
  assert.deepEqual(strip.commands, ["Status 0"]);
  assert.ok(![...plug.commands].some((command) => command.startsWith("Power")));

  const [file = ""] = await readdir(dir);
  const backup = JSON.parse(await readFile(join(dir, file), "utf8"));
  assert.equal(backup.length, 1);
  assert.equal(backup[0].voltageCal, 220);

  assert.equal(await cli("restore", join(dir, file)), 0);
  assert.equal(plug.state.voltageCal, 220);
});

test("calibrate accepts another target voltage", async (t) => {
  const { cli, output } = await setup(t);
  const plug = await fakeTasmota(t);
  assert.equal(await cli("calibrate", "--voltage", "235.5", "--host", plug.host), 0);
  assert.ok(plug.commands.includes("VoltageSet 235.5"));
  assert.match(output(), /1 calibrated, 0 failed/);
});

test("dry run and exclude change nothing", async (t) => {
  const { cli, dir, output } = await setup(t);
  const plug = await fakeTasmota(t);
  const other = await fakeTasmota(t);
  const hosts = ["--host", plug.host, "--host", other.host, "--exclude", other.host];
  assert.equal(await cli("calibrate", "--dry-run", ...hosts), 0);
  assert.deepEqual(plug.commands, ["Status 0"]);
  assert.deepEqual(other.commands, []);
  assert.deepEqual(await readdir(dir), []);
  assert.match(output(), /1 device\(s\) would be calibrated/);
});

test("one failing device does not stop the others", async (t) => {
  const { cli, output } = await setup(t);
  const stuck = await fakeTasmota(t, { name: "Broken", stuck: true });
  const dead = await fakeTasmota(t, { name: "Dead", voltage: 0 });
  const good = await fakeTasmota(t);
  const hosts = [stuck, dead, good].flatMap(({ host }) => ["--host", host]);
  assert.equal(await cli("calibrate", ...hosts), 1);
  assert.match(output(), /x Broken: reports 34 V instead of 230 V/);
  assert.match(output(), /x Dead: device measures no voltage/);
  assert.match(output(), /1 calibrated, 2 failed/);
  assert.ok(!dead.commands.some((command) => command.startsWith("VoltageSet")));
});

test("credentials only go to devices that ask for them", async (t) => {
  const { cli, output } = await setup(t, { TASMOTA_PASSWORD: "secret" });
  const locked = await fakeTasmota(t, { password: "secret" });
  const open = await fakeTasmota(t);
  const other = await fakeTasmota(t, { body: "[]" });
  const hosts = [locked, open, other].flatMap(({ host }) => ["--host", host]);
  assert.equal(await cli("scan", ...hosts), 1);
  assert.match(output(), /2 device\(s\) found/);
  assert.match(output(), /no Tasmota device found/);
  assert.ok(locked.urls.some((url) => url.includes("user=admin&password=secret")));
  assert.ok(![...open.urls, ...other.urls].some((url) => url.includes("password")));
});

test("reports devices with a missing password", async (t) => {
  const { cli, output } = await setup(t);
  const locked = await fakeTasmota(t, { password: "secret" });
  assert.equal(await cli("calibrate", "--host", locked.host), 1);
  assert.match(output(), /web password missing/);
});

test("ignores other web servers", async (t) => {
  const { cli, output } = await setup(t);
  const web = await fakeTasmota(t, { body: "<html>" });
  const json = await fakeTasmota(t, { body: "{}" });
  assert.equal(await cli("scan", "--host", web.host, "--host", json.host), 1);
  assert.match(output(), /0 device\(s\) found/);
});

test("reports slow devices instead of dropping them silently", async (t) => {
  const { cli, output } = await setup(t);
  const slow = await fakeTasmota(t, { silent: true });
  assert.equal(await cli("scan", "--timeout", "50", "--host", slow.host), 1);
  assert.match(output(), /no answer in time/);
});

test("reports hosts without a web server", async (t) => {
  const { cli, output } = await setup(t);
  assert.equal(await cli("scan", "--host", "127.0.0.1:1"), 1);
  assert.match(output(), /no Tasmota device found/);
});

test("restore refuses a different device and invalid files", async (t) => {
  const { cli, dir, output } = await setup(t);
  const plug = await fakeTasmota(t);
  const stuck = await fakeTasmota(t, { stuck: true });
  const file = join(dir, "backup.json");
  const entry = { host: plug.host, name: "Old", mac: "02:00:00:00:00:99", voltageCal: 1500 };
  const other = { host: stuck.host, name: "Stuck", mac: "02:00:00:00:00:01", voltageCal: 1500 };
  await writeFile(file, JSON.stringify([entry, other]));
  assert.equal(await cli("restore", file), 1);
  assert.equal(plug.state.voltageCal, 220);
  assert.match(output(), /x Old: a different device/);
  assert.match(output(), /x Stuck: VoltageCal is still 220/);

  await writeFile(file, '[{"host":"x"}]');
  assert.equal(await cli("restore", file), 2);
  assert.match(output(), /Not a valid backup/);
});

test("rejects wrong usage before contacting any device", async (t) => {
  const { cli } = await setup(t);
  const plug = await fakeTasmota(t);
  const wrong = [
    ["unknown"],
    ["calibrate", "extra"],
    ["calibrate", "--voltage", "23"],
    ["calibrate", "--voltage", "abc"],
    ["scan", "--timeout", ""],
    ["scan", "--nonsense"],
    ["restore"],
    ["restore", "file.json", "--dry-run"],
    [],
  ];
  for (const args of wrong)
    assert.equal(await cli(...args, "--host", plug.host), 2, args.join(" "));
  assert.equal(await cli("scan", "--subnet", "10.0.0.0/8"), 2);
  assert.deepEqual(plug.urls, []);
});

test("the executable prints the help", () => {
  const cli = join(import.meta.dirname, "../src/cli.ts");
  const result = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /calibrate/);
});
