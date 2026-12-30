import { join } from "node:path";
import { parseArgs } from "node:util";
import { readBackup, writeBackup } from "./backup.ts";
import {
  type BackupEntry,
  calibrate,
  calText,
  createBackup,
  DEFAULT_VERIFY,
  expected,
  type Goal,
  METRICS,
  plan,
  restore,
  type VerifyOptions,
} from "./calibration.ts";
import { type ClientOptions, TasmotaClient } from "./client.ts";
import { channelsOf, type Device, type Reading, scan, valueAt } from "./device.ts";
import { backupConfig, DEFAULT_UPGRADE, readFirmware, stampNow, upgrade } from "./maintenance.ts";
import { serve } from "./mcp.ts";
import { detectSubnet, hostsInSubnet } from "./network.ts";
import { mapLimit } from "./pool.ts";
import { VERSION } from "./version.ts";

const DEVICE_CONCURRENCY = 20;

export const HELP = `tasmota-cli <command> [options]

Commands:
  scan                Find and list Tasmota devices (read-only)
  calibrate           Calibrate all devices with energy metering using VoltageSet
  restore <file>      Write the calibration back from a backup
  firmware            Show firmware version, hardware and update address (read-only)
  backup-config       Save the configuration of the devices
  upgrade             Install the firmware at each device's update address
  mcp                 Serve these commands to AI agents (Model Context Protocol on stdio)

Options:
  --voltage <V>       Target voltage for calibrate, 100 to 260 (default: 230)
  --current <mA>      calibrate: measured current, 10 to 20000, needs one --host
  --power <W>         calibrate: measured power, 1 to 4000, needs one --host
  --frequency <Hz>    calibrate: mains frequency, 45 to 65
  --channel <n>       calibrate: only this channel of a two-channel device, 1 or 2
  --all               upgrade: every device that is found
  --json              scan, firmware: print JSON
  --subnet <CIDR>     Network to search (default: the network of this machine)
  --host <address>    Only this device, can be repeated
  --exclude <address> Skip this device, can be repeated
  --dry-run           calibrate, upgrade: show what would change without changing it
  --backup-dir <path> Where backups are stored (default: backups,
                      for mcp: ~/.tasmota-cli/backups)
  --timeout <ms>      Time limit per request (default: 15000)
  --version           Show the version
  --help              Show this help

Device web password: environment variables TASMOTA_PASSWORD and TASMOTA_USER.`;

export interface Context {
  log: (line: string) => void;
  env: NodeJS.ProcessEnv;
  verify?: VerifyOptions;
  /** How long to wait for a device that upgrades. */
  upgrade?: VerifyOptions;
  /** Streams of the MCP server; standard input and output by default. */
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : `${error}`);

const parse = (args: string[]) =>
  parseArgs({
    args,
    allowPositionals: true,
    options: {
      voltage: { type: "string" },
      current: { type: "string" },
      power: { type: "string" },
      frequency: { type: "string" },
      channel: { type: "string" },
      all: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      subnet: { type: "string" },
      host: { type: "string", multiple: true },
      exclude: { type: "string", multiple: true, default: [] },
      "dry-run": { type: "boolean", default: false },
      "backup-dir": { type: "string" },
      timeout: { type: "string", default: "15000" },
      help: { type: "boolean", default: false },
      version: { type: "boolean", default: false },
    },
  });

type Options = ReturnType<typeof parse>["values"];

function numberOption(name: string, raw: string, min: number, max: number): number {
  const value = Number(raw);
  if (!raw.trim() || !(value >= min && value <= max)) {
    throw new Error(`--${name} must be between ${min} and ${max}`);
  }
  return value;
}

async function findDevices(options: Options, client: ClientOptions, log: Context["log"]) {
  let hosts = options.host;
  if (!hosts) {
    const subnet = options.subnet ?? detectSubnet();
    log(`Searching ${subnet} ...`);
    hosts = hostsInSubnet(subnet);
  }
  const wanted = [...new Set(hosts)].filter((host) => !options.exclude.includes(host));
  const { devices, locked, timedOut } = await scan(wanted, client);
  for (const host of locked) log(`! ${host}: web password missing or wrong`);
  // Without --host this may be any slow web server, so it is a warning and not a failure.
  for (const host of timedOut) log(`! ${host}: no answer in time, try a higher --timeout`);
  if (!options.host) return { devices, problems: locked.length };

  const seen = new Set([...devices.map((device) => device.host), ...locked, ...timedOut]);
  const missing = wanted.filter((host) => !seen.has(host));
  for (const host of missing) log(`! ${host}: no Tasmota device found`);
  return { devices, problems: locked.length + timedOut.length + missing.length };
}

const shown = (reading: Reading | undefined): string =>
  Array.isArray(reading) ? reading.join("/") : `${reading ?? "?"}`;

const describe = (device: Device): string => {
  const readings = [
    `${shown(device.voltage)} V`,
    ...(device.current === undefined ? [] : [`${shown(device.current)} A`]),
    ...(device.power === undefined ? [] : [`${shown(device.power)} W`]),
    ...(device.frequency === undefined ? [] : [`${shown(device.frequency)} Hz`]),
  ];
  const metering = device.voltage === undefined ? "no energy metering" : readings.join("  ");
  return `${device.host}  ${device.name}  ${device.version}  ${metering}`;
};

const label = (device: Device, channel: number): string =>
  channelsOf(device) > 1 ? `${device.name} ch${channel}` : device.name;

/** What `calibrate` should set. Without --current and --power it is the voltage alone. */
function goalsOf(options: Options): Goal[] {
  const load = options.current !== undefined || options.power !== undefined;
  if (load && options.host?.length !== 1) {
    throw new Error("--current and --power need exactly one --host: the load differs per device");
  }
  const goals: Goal[] = [];
  const add = (metric: Goal["metric"], raw: string | undefined, min: number, max: number) => {
    if (raw !== undefined) goals.push({ metric, value: numberOption(metric, raw, min, max) });
  };
  const other = load || options.frequency !== undefined;
  add("voltage", options.voltage ?? (other ? undefined : "230"), 100, 260);
  add("current", options.current, 10, 20_000);
  add("power", options.power, 1, 4000);
  add("frequency", options.frequency, 45, 65);
  return goals;
}

async function runCalibrate(
  devices: Device[],
  goals: Goal[],
  channel: number | undefined,
  options: Options,
  client: ClientOptions,
  context: Context,
): Promise<number> {
  const { log } = context;
  const metering = devices.filter((device) => device.voltage !== undefined);
  for (const device of devices) {
    if (device.voltage === undefined) log(`- ${device.name}: skipped, no energy metering`);
  }

  let failed = 0;
  const fail = (name: string, error: unknown) => {
    failed++;
    log(`x ${name}: ${message(error)}`);
  };
  const planned = metering.flatMap((device) => {
    try {
      return [{ device, steps: plan(device, goals, channel) }];
    } catch (error) {
      fail(device.name, error);
      return [];
    }
  });

  if (options["dry-run"]) {
    for (const { device, steps } of planned) {
      for (const step of steps) {
        const { unit } = METRICS[step.metric];
        const now = shown(valueAt(device[step.metric], step.channel));
        log(`~ ${label(device, step.channel)}: ${now} ${unit} -> ${expected(step)} ${unit}`);
      }
    }
    log(`Dry run: ${planned.length} device(s) would be calibrated`);
    return failed;
  }

  // Every backup is on disk before the first device is changed.
  const saved = await mapLimit(planned, DEVICE_CONCURRENCY, async ({ device, steps }) => {
    try {
      const entry = await createBackup(new TasmotaClient(device.host, client), device, goals);
      return { device, steps, entry };
    } catch (error) {
      fail(device.name, error);
      return undefined;
    }
  });
  const ready = saved.filter((item) => item !== undefined);
  if (ready.length > 0) {
    const entries: BackupEntry[] = ready.map(({ entry }) => entry);
    log(`Backup: ${await writeBackup(options["backup-dir"] ?? "backups", entries)}`);
  }

  await mapLimit(ready, DEVICE_CONCURRENCY, async ({ device, steps, entry }) => {
    try {
      const target = new TasmotaClient(entry.host, client);
      for (const step of steps) {
        const { name, unit, cal } = METRICS[step.metric];
        const result = await calibrate(target, step, context.verify ?? DEFAULT_VERIFY);
        if (!result.ok) {
          const after = result.after ?? "?";
          throw new Error(`reports ${after} ${unit} instead of ${expected(step)} ${unit}`);
        }
        const old = valueAt(entry[cal], step.channel);
        log(
          `✓ ${label(device, step.channel)}: ${result.before} ${unit} -> ${result.after} ${unit} ` +
            `(${name}Cal ${old} -> ${result.cal})`,
        );
      }
    } catch (error) {
      fail(entry.name, error);
    }
  });
  log(`${metering.length - failed} calibrated, ${failed} failed`);
  return failed;
}

/** Saves the configuration of every device; returns those that worked. */
async function saveConfigs(
  devices: Device[],
  options: Options,
  client: ClientOptions,
  log: Context["log"],
): Promise<Device[]> {
  const dir = join(options["backup-dir"] ?? "backups", `config-${stampNow()}`);
  const results = await mapLimit(devices, DEVICE_CONCURRENCY, async (device) => {
    try {
      const target = new TasmotaClient(device.host, client);
      const { file, bytes } = await backupConfig(target, device, dir);
      log(`✓ ${device.name}: ${file} (${bytes} bytes)`);
      return device;
    } catch (error) {
      log(`x ${device.name}: no configuration backup: ${message(error)}`);
      return undefined;
    }
  });
  return results.filter((device) => device !== undefined);
}

async function runFirmware(
  devices: Device[],
  options: Options,
  client: ClientOptions,
  context: Context,
  warnings: string[],
): Promise<number> {
  const { log } = context;
  let failed = 0;
  const found = await mapLimit(devices, DEVICE_CONCURRENCY, async (device) => {
    try {
      return await readFirmware(new TasmotaClient(device.host, client), device);
    } catch (error) {
      failed++;
      warnings.push(`${device.name}: ${message(error)}`);
      return undefined;
    }
  });
  const list = found.filter((item) => item !== undefined);
  if (options.json) {
    log(JSON.stringify({ devices: list, problems: warnings }));
    return failed;
  }
  for (const item of list) {
    log(`${item.host}  ${item.name}  ${item.version}  ${item.hardware}  ${item.otaUrl}`);
  }
  for (const warning of warnings.slice(warnings.length - failed)) log(`x ${warning}`);
  log(`${list.length} device(s) found`);
  return failed;
}

/** One device after the other, and none after a failure: a bad update address must not hit all. */
async function runUpgrade(
  devices: Device[],
  options: Options,
  client: ClientOptions,
  context: Context,
): Promise<number> {
  const { log } = context;
  if (options["dry-run"]) {
    let failed = 0;
    for (const device of devices) {
      try {
        const { otaUrl } = await readFirmware(new TasmotaClient(device.host, client), device);
        log(`~ ${device.name}: ${device.version} would install ${otaUrl}`);
      } catch (error) {
        failed++;
        log(`x ${device.name}: ${message(error)}`);
      }
    }
    log(`Dry run: ${devices.length - failed} device(s) would be upgraded`);
    return failed;
  }

  const ready = await saveConfigs(devices, options, client, log);
  let upgraded = 0;
  let failed = devices.length - ready.length;
  for (const [index, device] of ready.entries()) {
    try {
      const target = new TasmotaClient(device.host, client);
      const version = await upgrade(target, context.upgrade ?? DEFAULT_UPGRADE);
      upgraded++;
      log(`✓ ${device.name}: ${device.version} -> ${version}`);
    } catch (error) {
      failed++;
      log(`x ${device.name}: ${message(error)}`);
      const rest = ready.slice(index + 1);
      for (const other of rest) log(`- ${other.name}: not upgraded after the failure`);
      failed += rest.length;
      break;
    }
  }
  log(`${upgraded} upgraded, ${failed} failed`);
  return failed;
}

async function runRestore(
  file: string,
  options: Options,
  client: ClientOptions,
  log: Context["log"],
) {
  const entries = (await readBackup(file)).filter(
    ({ host }) => !options.exclude.includes(host) && (!options.host || options.host.includes(host)),
  );
  const results = await mapLimit(entries, DEVICE_CONCURRENCY, async (entry) => {
    try {
      await restore(new TasmotaClient(entry.host, client), entry);
      const values = Object.values(METRICS)
        .filter(({ cal }) => entry[cal] !== undefined)
        .map(({ name, cal }) => `${name}Cal ${calText(entry[cal] ?? 0)}`);
      log(`✓ ${entry.name}: ${values.join(", ")}`);
      return true;
    } catch (error) {
      log(`x ${entry.name}: ${message(error)}`);
      return false;
    }
  });
  const failed = results.filter((ok) => !ok).length;
  log(`${results.length - failed} restored, ${failed} failed`);
  return failed;
}

/** Runs the CLI. Exit code: 0 success, 1 at least one device failed, 2 wrong usage. */
export async function run(args: string[], context: Context): Promise<number> {
  const { log, env } = context;
  try {
    const { values: options, positionals } = parse(args);
    const [command, file, ...rest] = positionals;
    if (options.version) {
      log(`tasmota-cli ${VERSION}`);
      return 0;
    }
    if (options.help || !command) {
      log(HELP);
      return options.help ? 0 : 2;
    }
    const goals = goalsOf(options);
    const client: ClientOptions = {
      timeoutMs: numberOption("timeout", options.timeout, 1, 60_000),
      user: env.TASMOTA_USER,
      password: env.TASMOTA_PASSWORD,
    };

    if (options.json && command !== "scan" && command !== "firmware") {
      throw new Error("--json only works with scan and firmware");
    }
    if (options.all && command !== "upgrade") throw new Error("--all only works with upgrade");
    const channel =
      options.channel === undefined ? undefined : numberOption("channel", options.channel, 1, 2);
    if (command === "mcp" && !file) {
      await serve(context, { backupDir: options["backup-dir"], timeout: options.timeout });
      return 0;
    }
    if (command === "restore") {
      if (!file || rest.length > 0) throw new Error("restore needs exactly one backup file");
      if (options["dry-run"]) throw new Error("--dry-run only works with calibrate and upgrade");
      return (await runRestore(file, options, client, log)) > 0 ? 1 : 0;
    }
    const commands = ["scan", "calibrate", "firmware", "backup-config", "upgrade"];
    if (!commands.includes(command) || file) {
      throw new Error(`Unknown command: ${positionals.join(" ")}`);
    }
    if (command === "upgrade" && !options.host && !options.all) {
      throw new Error("upgrade needs --host or --all");
    }

    const warnings: string[] = [];
    const collect = (line: string) => {
      if (line.startsWith("! ")) warnings.push(line.slice(2));
    };
    if (options["dry-run"] && command !== "calibrate" && command !== "upgrade") {
      throw new Error("--dry-run only works with calibrate and upgrade");
    }
    const { devices, problems } = await findDevices(options, client, options.json ? collect : log);
    if (command === "scan") {
      if (options.json) {
        log(JSON.stringify({ devices, problems: warnings }));
        return problems > 0 ? 1 : 0;
      }
      for (const device of devices) log(describe(device));
      log(`${devices.length} device(s) found`);
      return problems > 0 ? 1 : 0;
    }
    let failed: number;
    if (command === "firmware") {
      failed = await runFirmware(devices, options, client, context, warnings);
    } else if (command === "backup-config") {
      const saved = await saveConfigs(devices, options, client, log);
      failed = devices.length - saved.length;
      log(`${saved.length} saved, ${failed} failed`);
    } else if (command === "upgrade") {
      failed = await runUpgrade(devices, options, client, context);
    } else {
      failed = await runCalibrate(devices, goals, channel, options, client, context);
    }
    return failed + problems > 0 ? 1 : 0;
  } catch (error) {
    log(`Error: ${message(error)}`);
    return 2;
  }
}
