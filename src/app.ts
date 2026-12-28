import { parseArgs } from "node:util";
import { readBackup, writeBackup } from "./backup.ts";
import {
  type BackupEntry,
  calibrate,
  createBackup,
  DEFAULT_VERIFY,
  restore,
  type VerifyOptions,
} from "./calibration.ts";
import { type ClientOptions, TasmotaClient } from "./client.ts";
import { type Device, scan } from "./device.ts";
import { detectSubnet, hostsInSubnet } from "./network.ts";
import { mapLimit } from "./pool.ts";

const DEVICE_CONCURRENCY = 20;

export const HELP = `tasmota-tools <command> [options]

Commands:
  scan                Find and list Tasmota devices (read-only)
  calibrate           Calibrate all devices with energy metering using VoltageSet
  restore <file>      Write VoltageCal back from a backup

Options:
  --voltage <V>       Target voltage for calibrate, 100 to 260 (default: 230)
  --subnet <CIDR>     Network to search (default: the network of this machine)
  --host <address>    Only this device, can be repeated
  --exclude <address> Skip this device, can be repeated
  --dry-run           calibrate: show what would change without changing it
  --backup-dir <path> Where backups are stored (default: backups)
  --timeout <ms>      Time limit per request (default: 15000)
  --help              Show this help

Device web password: environment variables TASMOTA_PASSWORD and TASMOTA_USER.`;

export interface Context {
  log: (line: string) => void;
  env: NodeJS.ProcessEnv;
  verify?: VerifyOptions;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : `${error}`);

const parse = (args: string[]) =>
  parseArgs({
    args,
    allowPositionals: true,
    options: {
      voltage: { type: "string", default: "230" },
      subnet: { type: "string" },
      host: { type: "string", multiple: true },
      exclude: { type: "string", multiple: true, default: [] },
      "dry-run": { type: "boolean", default: false },
      "backup-dir": { type: "string", default: "backups" },
      timeout: { type: "string", default: "15000" },
      help: { type: "boolean", default: false },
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

const describe = (device: Device): string =>
  `${device.host}  ${device.name}  ${device.version}  ${
    device.voltage === undefined ? "no energy metering" : `${device.voltage} V`
  }`;

async function runCalibrate(
  devices: Device[],
  target: number,
  options: Options,
  client: ClientOptions,
  context: Context,
): Promise<number> {
  const { log } = context;
  const metering = devices.filter((device) => device.voltage !== undefined);
  for (const device of devices) {
    if (device.voltage === undefined) log(`- ${device.name}: skipped, no energy metering`);
  }
  if (options["dry-run"]) {
    for (const device of metering) log(`~ ${device.name}: ${device.voltage} V -> ${target} V`);
    log(`Dry run: ${metering.length} device(s) would be calibrated`);
    return 0;
  }

  let failed = 0;
  const fail = (name: string, error: unknown) => {
    failed++;
    log(`x ${name}: ${message(error)}`);
  };

  // Every backup is on disk before the first device is changed.
  const saved = await mapLimit(metering, DEVICE_CONCURRENCY, async (device) => {
    try {
      return await createBackup(new TasmotaClient(device.host, client), device);
    } catch (error) {
      fail(device.name, error);
      return undefined;
    }
  });
  const entries = saved.filter((entry): entry is BackupEntry => entry !== undefined);
  if (entries.length > 0) log(`Backup: ${await writeBackup(options["backup-dir"], entries)}`);

  await mapLimit(entries, DEVICE_CONCURRENCY, async (entry) => {
    try {
      const device = new TasmotaClient(entry.host, client);
      const result = await calibrate(device, target, context.verify ?? DEFAULT_VERIFY);
      if (!result.ok) throw new Error(`reports ${result.after ?? "?"} V instead of ${target} V`);
      log(
        `✓ ${entry.name}: ${result.before} V -> ${result.after} V ` +
          `(VoltageCal ${entry.voltageCal} -> ${result.voltageCal})`,
      );
    } catch (error) {
      fail(entry.name, error);
    }
  });
  log(`${metering.length - failed} calibrated, ${failed} failed`);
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
      log(`✓ ${entry.name}: VoltageCal ${entry.voltageCal}`);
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
    if (options.help || !command) {
      log(HELP);
      return options.help ? 0 : 2;
    }
    const target = numberOption("voltage", options.voltage, 100, 260);
    const client: ClientOptions = {
      timeoutMs: numberOption("timeout", options.timeout, 1, 60_000),
      user: env.TASMOTA_USER,
      password: env.TASMOTA_PASSWORD,
    };

    if (command === "restore") {
      if (!file || rest.length > 0) throw new Error("restore needs exactly one backup file");
      if (options["dry-run"]) throw new Error("--dry-run only works with calibrate");
      return (await runRestore(file, options, client, log)) > 0 ? 1 : 0;
    }
    if ((command !== "scan" && command !== "calibrate") || file) {
      throw new Error(`Unknown command: ${positionals.join(" ")}`);
    }

    const { devices, problems } = await findDevices(options, client, log);
    if (command === "scan") {
      for (const device of devices) log(describe(device));
      log(`${devices.length} device(s) found`);
      return problems > 0 ? 1 : 0;
    }
    const failed = await runCalibrate(devices, target, options, client, context);
    return failed + problems > 0 ? 1 : 0;
  } catch (error) {
    log(`Error: ${message(error)}`);
    return 2;
  }
}
