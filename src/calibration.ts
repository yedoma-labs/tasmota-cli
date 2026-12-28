import { setTimeout as sleep } from "node:timers/promises";
import type { TasmotaClient } from "./client.ts";
import { type Device, readDevice, readVoltage } from "./device.ts";

export interface BackupEntry {
  host: string;
  name: string;
  mac: string;
  voltageCal: number;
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
  voltageCal: number;
  ok: boolean;
}

export async function readVoltageCal(client: TasmotaClient): Promise<number> {
  const value = (await client.command("VoltageCal")).VoltageCal;
  if (typeof value !== "number") throw new Error("cannot read VoltageCal");
  return value;
}

export async function createBackup(client: TasmotaClient, device: Device): Promise<BackupEntry> {
  const { host, name, mac } = device;
  return { host, name, mac, voltageCal: await readVoltageCal(client) };
}

/** Sets the voltage reference and waits until the device reports the target voltage. */
export async function calibrate(
  client: TasmotaClient,
  target: number,
  verify: VerifyOptions = DEFAULT_VERIFY,
): Promise<CalibrationResult> {
  const before = await readVoltage(client);
  if (!before) throw new Error("device measures no voltage (0 V)");
  await client.command(`VoltageSet ${target}`);

  let after: number | undefined;
  let ok = false;
  for (let attempt = 0; attempt < verify.attempts && !ok; attempt++) {
    await sleep(verify.intervalMs);
    after = await readVoltage(client);
    ok = after !== undefined && Math.abs(after - target) <= target * verify.tolerance;
  }
  return { before, after, voltageCal: await readVoltageCal(client), ok };
}

/** Writes a saved VoltageCal back, only if the same device still answers at that address. */
export async function restore(client: TasmotaClient, entry: BackupEntry): Promise<void> {
  const device = await readDevice(client);
  if (!device || device.mac !== entry.mac) {
    throw new Error("a different device answers at this address");
  }
  await client.command(`VoltageCal ${entry.voltageCal}`);
  const actual = await readVoltageCal(client);
  if (actual !== entry.voltageCal) throw new Error(`VoltageCal is still ${actual}`);
}
