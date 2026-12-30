import { setTimeout as sleep } from "node:timers/promises";
import type { TasmotaClient } from "./client.ts";
import { type Device, readDevice, readValue } from "./device.ts";

/** What can be calibrated. `divisor` converts the given value to the unit the device reports. */
export const METRICS = {
  voltage: { name: "Voltage", unit: "V", divisor: 1, resolution: 0, cal: "voltageCal" },
  current: { name: "Current", unit: "A", divisor: 1000, resolution: 0.005, cal: "currentCal" },
  power: { name: "Power", unit: "W", divisor: 1, resolution: 1, cal: "powerCal" },
} as const;

export type Metric = keyof typeof METRICS;

export interface Goal {
  metric: Metric;
  /** Volt, milliampere or watt, as `VoltageSet`, `CurrentSet` and `PowerSet` take it. */
  value: number;
}

/** The reading a device should show after calibrating. */
export const expected = ({ metric, value }: Goal): number => value / METRICS[metric].divisor;

export interface BackupEntry {
  host: string;
  name: string;
  mac: string;
  voltageCal: number;
  currentCal?: number;
  powerCal?: number;
}

export interface VerifyOptions {
  attempts: number;
  intervalMs: number;
  /** Allowed deviation from the target, as a fraction. */
  tolerance: number;
}

export const DEFAULT_VERIFY: VerifyOptions = { attempts: 5, intervalMs: 3000, tolerance: 0.03 };

export interface CalibrationResult {
  before: number;
  after: number | undefined;
  cal: number;
  ok: boolean;
}

/** Reads `VoltageCal`, `CurrentCal` or `PowerCal`. */
export async function readCal(client: TasmotaClient, metric: Metric): Promise<number> {
  const command = `${METRICS[metric].name}Cal`;
  const value = (await client.command(command))[command];
  if (typeof value !== "number") throw new Error(`cannot read ${command}`);
  return value;
}

export async function createBackup(
  client: TasmotaClient,
  device: Device,
  goals: readonly Goal[],
): Promise<BackupEntry> {
  const { host, name, mac } = device;
  const entry: BackupEntry = { host, name, mac, voltageCal: await readCal(client, "voltage") };
  for (const { metric } of goals) {
    if (metric !== "voltage") entry[METRICS[metric].cal] = await readCal(client, metric);
  }
  return entry;
}

/** Sets a reference value and waits until the device reports it. */
export async function calibrate(
  client: TasmotaClient,
  goal: Goal,
  verify: VerifyOptions = DEFAULT_VERIFY,
): Promise<CalibrationResult> {
  const { name, unit, resolution } = METRICS[goal.metric];
  const before = await readValue(client, goal.metric);
  if (!before) throw new Error(`device measures no ${goal.metric} (0 ${unit})`);
  await client.command(`${name}Set ${goal.value}`);

  const target = expected(goal);
  const allowed = Math.max(target * verify.tolerance, resolution);
  let after: number | undefined;
  let ok = false;
  for (let attempt = 0; attempt < verify.attempts && !ok; attempt++) {
    await sleep(verify.intervalMs);
    after = await readValue(client, goal.metric);
    ok = after !== undefined && Math.abs(after - target) <= allowed;
  }
  return { before, after, cal: await readCal(client, goal.metric), ok };
}

/** Writes saved calibration values back, only if the same device still answers at that address. */
export async function restore(client: TasmotaClient, entry: BackupEntry): Promise<void> {
  const device = await readDevice(client);
  if (!device || device.mac !== entry.mac) {
    throw new Error("a different device answers at this address");
  }
  for (const { name, cal } of Object.values(METRICS)) {
    const value = entry[cal];
    if (value === undefined) continue;
    await client.command(`${name}Cal ${value}`);
    const actual = (await client.command(`${name}Cal`))[`${name}Cal`];
    if (actual !== value) throw new Error(`${name}Cal is still ${actual}`);
  }
}
