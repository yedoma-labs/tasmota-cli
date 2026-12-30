import { setTimeout as sleep } from "node:timers/promises";
import type { TasmotaClient } from "./client.ts";
import { channelsOf, type Device, type Reading, readDevice, readValue, valueAt } from "./device.ts";

/** What can be calibrated. `divisor` converts the given value to the unit the device reports. */
export const METRICS = {
  voltage: { name: "Voltage", unit: "V", divisor: 1, resolution: 0, cal: "voltageCal" },
  current: { name: "Current", unit: "A", divisor: 1000, resolution: 0.005, cal: "currentCal" },
  power: { name: "Power", unit: "W", divisor: 1, resolution: 1, cal: "powerCal" },
  frequency: { name: "Frequency", unit: "Hz", divisor: 1, resolution: 0, cal: "frequencyCal" },
} as const;

export type Metric = keyof typeof METRICS;

export interface Goal {
  metric: Metric;
  /** Volt, milliampere, watt or hertz, as `VoltageSet` and friends take it. */
  value: number;
}

/** One value to set on one channel of a device. */
export interface Step extends Goal {
  channel: number;
}

/** The reading a device should show after calibrating. */
export const expected = ({ metric, value }: Goal): number => value / METRICS[metric].divisor;

/** Calibration values of a device; two-channel devices have one per channel. */
export type Cal = number | number[];

export interface BackupEntry {
  host: string;
  name: string;
  mac: string;
  voltageCal: Cal;
  currentCal?: Cal;
  powerCal?: Cal;
  frequencyCal?: Cal;
}

export interface VerifyOptions {
  attempts: number;
  intervalMs: number;
  /** Allowed deviation from the target, as a fraction. */
  tolerance: number;
}

export const DEFAULT_VERIFY: VerifyOptions = { attempts: 5, intervalMs: 3000, tolerance: 0.03 };
// The mains frequency hardly varies, so three percent would accept anything.
const FREQUENCY_TOLERANCE = 0.005;

/** Which channels of a device the goals apply to. */
export function plan(device: Device, goals: readonly Goal[], channel?: number): Step[] {
  const channels = channelsOf(device);
  // Tasmota stores one calibration for all phases of such a device.
  if (channels > 2) throw new Error(`calibrating ${channels} channels is not supported`);
  if (channel !== undefined && channel > channels) throw new Error(`has no channel ${channel}`);

  return goals.flatMap((goal) => {
    if (goal.metric === "frequency") return [{ ...goal, channel: 1 }];
    if (channel !== undefined) return [{ ...goal, channel }];
    if (channels === 1) return [{ ...goal, channel: 1 }];
    if (goal.metric !== "voltage") throw new Error("has two channels, pass --channel 1 or 2");
    // With one measurement for both channels there is only one to calibrate.
    const count = Array.isArray(device.voltage) ? 2 : 1;
    return Array.from({ length: count }, (_, i) => ({ ...goal, channel: i + 1 }));
  });
}

/** Reads `VoltageCal`, `CurrentCal`, `PowerCal` or `FrequencyCal`. */
export async function readCal(client: TasmotaClient, metric: Metric): Promise<Cal> {
  const command = `${METRICS[metric].name}Cal`;
  const value = (await client.command(command))[command];
  if (typeof value === "number") return value;
  if (Array.isArray(value) && value.every((v) => typeof v === "number")) return value;
  throw new Error(`cannot read ${command}`);
}

export const calText = (cal: Cal): string => (Array.isArray(cal) ? cal.join("/") : `${cal}`);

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

export interface CalibrationResult {
  before: number;
  after: number | undefined;
  cal: number | undefined;
  ok: boolean;
}

/** Sets a reference value and waits until the device reports it. */
export async function calibrate(
  client: TasmotaClient,
  step: Step,
  verify: VerifyOptions = DEFAULT_VERIFY,
): Promise<CalibrationResult> {
  const { metric, channel } = step;
  const { name, unit, resolution } = METRICS[metric];
  const read = async () => valueAt(await readValue(client, metric), channel);
  const before = await read();
  if (!before) throw new Error(`device measures no ${metric} (0 ${unit})`);
  await client.command(`${name}Set${channel > 1 ? channel : ""} ${step.value}`);

  const target = expected(step);
  const tolerance = metric === "frequency" ? FREQUENCY_TOLERANCE : verify.tolerance;
  const allowed = Math.max(target * tolerance, resolution);
  let after: number | undefined;
  let ok = false;
  for (let attempt = 0; attempt < verify.attempts && !ok; attempt++) {
    await sleep(verify.intervalMs);
    after = await read();
    ok = after !== undefined && Math.abs(after - target) <= allowed;
  }
  const cal: Reading = await readCal(client, metric);
  return { before, after, cal: valueAt(cal, channel), ok };
}

/** Writes saved calibration values back, only if the same device still answers at that address. */
export async function restore(client: TasmotaClient, entry: BackupEntry): Promise<void> {
  const device = await readDevice(client);
  if (!device || device.mac !== entry.mac) {
    throw new Error("a different device answers at this address");
  }
  for (const [metric, { name, cal }] of Object.entries(METRICS)) {
    const value = entry[cal];
    if (value === undefined) continue;
    const values = Array.isArray(value) ? value : [value];
    for (const [i, channel] of values.entries()) {
      await client.command(`${name}Cal${Array.isArray(value) ? i + 1 : ""} ${channel}`);
    }
    const actual = await readCal(client, metric as Metric);
    if (calText(actual) !== calText(value))
      throw new Error(`${name}Cal is still ${calText(actual)}`);
  }
}
