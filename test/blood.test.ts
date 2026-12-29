// End-to-end tests of the Blood binary against the same fake devices as the TypeScript version.
// Set TASMOTA_CLI_BIN to the binary built from blood/; without it these tests are skipped.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { fakeTasmota } from "./fake-tasmota.ts";

const bin = process.env.TASMOTA_CLI_BIN && resolve(process.env.TASMOTA_CLI_BIN);
const skip = bin ? false : "TASMOTA_CLI_BIN is not set";

async function setup(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const dir = await mkdtemp(join(tmpdir(), "tasmota-cli-blood-"));
  t.after(() => rm(dir, { recursive: true }));
  let output = "";
  const exec = (...args: string[]) =>
    new Promise<number>((done) => {
      // Windows cannot open sockets without SystemRoot.
      const system = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
      const options = { env: { ...system, ...env }, timeout: 60_000 };
      execFile(bin ?? "", args, options, (error, stdout, stderr) => {
        output += stdout + stderr;
        done(error ? Number(error.code ?? -1) : 0);
      });
    });
  return {
    dir,
    output: () => output,
    exec,
    cli: (...args: string[]) => exec(...args, "--backup-dir", dir),
  };
}

test("blood: scan shows devices and changes nothing", { skip }, async (t) => {
  const { cli, output } = await setup(t);
  const plug = await fakeTasmota(t);
  const strip = await fakeTasmota(t, { name: "Strip", voltage: null });
  assert.equal(await cli("scan", "--host", plug.host, "--host", strip.host), 0, output());
  assert.match(output(), /Lamp {2}16\.1\.0 {2}34 V/);
  assert.match(output(), /Strip .*no energy metering/);
  assert.deepEqual(plug.commands, ["Status 0"]);
});

test("blood: calibrate, skip devices without metering and restore", { skip }, async (t) => {
  const { cli, dir, output } = await setup(t);
  const plug = await fakeTasmota(t);
  const strip = await fakeTasmota(t, { name: "Strip", voltage: null });
  assert.equal(await cli("calibrate", "--host", plug.host, "--host", strip.host), 0, output());
  assert.equal(plug.state.voltageCal, 1488);
  assert.match(output(), /Lamp: 34 V -> 230 V \(VoltageCal 220 -> 1488\)/);
  assert.deepEqual(strip.commands, ["Status 0"]);
  assert.ok(!plug.commands.some((command) => command.startsWith("Power")));

  const [file = ""] = await readdir(dir);
  const backup = JSON.parse(await readFile(join(dir, file), "utf8"));
  assert.deepEqual(backup, [
    { host: plug.host, name: "Lamp", mac: "02:00:00:00:00:01", voltageCal: 220 },
  ]);

  assert.equal(await cli("restore", join(dir, file)), 0, output());
  assert.equal(plug.state.voltageCal, 220);
});

test("blood: other target voltage, dry run and exclude", { skip }, async (t) => {
  const { cli, dir, output } = await setup(t);
  const plug = await fakeTasmota(t);
  const other = await fakeTasmota(t);
  const hosts = ["--host", plug.host, "--host", other.host, "--exclude", other.host];
  assert.equal(await cli("calibrate", "--dry-run", ...hosts), 0, output());
  assert.deepEqual(plug.commands, ["Status 0"]);
  assert.deepEqual(other.commands, []);
  assert.deepEqual(await readdir(dir), []);
  assert.match(output(), /1 device\(s\) would be calibrated/);

  assert.equal(await cli("calibrate", "--voltage", "235.5", ...hosts), 0, output());
  assert.ok(plug.commands.includes("VoltageSet 235.5"));
  assert.match(output(), /1 calibrated, 0 failed/);
});

test("blood: one failing device does not stop the others", { skip }, async (t) => {
  const { cli, output } = await setup(t);
  const stuck = await fakeTasmota(t, { name: "Broken", stuck: true });
  const dead = await fakeTasmota(t, { name: "Dead", voltage: 0 });
  const good = await fakeTasmota(t);
  const hosts = [stuck, dead, good].flatMap(({ host }) => ["--host", host]);
  assert.equal(await cli("calibrate", ...hosts), 1, output());
  assert.match(output(), /x Broken: reports 34 V instead of 230 V/);
  assert.match(output(), /x Dead: device measures no voltage/);
  assert.match(output(), /1 calibrated, 2 failed/);
  assert.ok(!dead.commands.some((command) => command.startsWith("VoltageSet")));
});

test("blood: credentials only go to devices that ask for them", { skip }, async (t) => {
  const { cli, output } = await setup(t, { TASMOTA_PASSWORD: "s3cr&t =x" });
  const locked = await fakeTasmota(t, { password: "s3cr&t =x" });
  const open = await fakeTasmota(t);
  const other = await fakeTasmota(t, { body: "[]" });
  const hosts = [locked, open, other].flatMap(({ host }) => ["--host", host]);
  assert.equal(await cli("scan", ...hosts), 1, output());
  assert.match(output(), /2 device\(s\) found/);
  assert.match(output(), /no Tasmota device found/);
  assert.ok(locked.urls.some((url) => url.includes("user=admin&password=")));
  assert.ok(![...open.urls, ...other.urls].some((url) => url.includes("password")));
});

test("blood: errors never show the password", { skip }, async (t) => {
  const { cli, output } = await setup(t, { TASMOTA_PASSWORD: "topsecret" });
  const locked = await fakeTasmota(t, { password: "different" });
  const slow = await fakeTasmota(t, { silent: true });
  assert.equal(await cli("calibrate", "--host", locked.host), 1, output());
  assert.equal(await cli("scan", "--timeout", "200", "--host", slow.host), 1, output());
  assert.match(output(), /web password missing/);
  assert.match(output(), /no answer in time/);
  assert.doesNotMatch(output(), /topsecret/);
});

test("blood: ignores other web servers and unused addresses", { skip }, async (t) => {
  const { cli, output } = await setup(t);
  const web = await fakeTasmota(t, { body: "<html>" });
  const json = await fakeTasmota(t, { body: "{}" });
  const hosts = [web.host, json.host, "127.0.0.1:1"].flatMap((host) => ["--host", host]);
  assert.equal(await cli("scan", ...hosts), 1, output());
  assert.match(output(), /0 device\(s\) found/);
});

test("blood: accepts a host name", { skip }, async (t) => {
  const { cli, output } = await setup(t);
  const plug = await fakeTasmota(t);
  const host = plug.host.replace("127.0.0.1", "localhost");
  assert.equal(await cli("scan", "--host", host), 0, output());
  assert.match(output(), /1 device\(s\) found/);
});

test("blood: restore refuses a different device and invalid files", { skip }, async (t) => {
  const { cli, dir, output } = await setup(t);
  const plug = await fakeTasmota(t);
  const stuck = await fakeTasmota(t, { stuck: true });
  const file = join(dir, "backup.json");
  const entry = { host: plug.host, name: "Old", mac: "02:00:00:00:00:99", voltageCal: 1500 };
  const other = { host: stuck.host, name: "Stuck", mac: "02:00:00:00:00:01", voltageCal: 1500 };
  await writeFile(file, JSON.stringify([entry, other]));
  assert.equal(await cli("restore", file), 1, output());
  assert.equal(plug.state.voltageCal, 220);
  assert.match(output(), /x Old: a different device/);
  assert.match(output(), /x Stuck: VoltageCal is still 220/);

  await writeFile(file, '[{"host":"x"}]');
  assert.equal(await cli("restore", file), 2, output());
  assert.match(output(), /Not a valid backup/);
});

test("blood: rejects wrong usage before contacting any device", { skip }, async (t) => {
  const { cli, exec, output } = await setup(t);
  const plug = await fakeTasmota(t);
  const wrong = [
    ["unknown"],
    ["calibrate", "extra"],
    ["calibrate", "--voltage", "23"],
    ["calibrate", "--voltage", "abc"],
    ["calibrate", "--voltage", "nan"],
    ["scan", "--timeout", ""],
    ["scan", "--nonsense"],
    ["restore"],
    ["restore", "file.json", "--dry-run"],
    [],
  ];
  for (const args of wrong)
    assert.equal(await cli(...args, "--host", plug.host), 2, `${args.join(" ")}: ${output()}`);
  assert.equal(await cli("scan", "--subnet", "10.0.0.0/8"), 2, output());
  assert.deepEqual(plug.urls, []);
  assert.equal(await exec("--help"), 0);
  assert.match(output(), /calibrate/);
});
