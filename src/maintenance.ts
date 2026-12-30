// Firmware information, configuration backups and upgrades.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { VerifyOptions } from "./calibration.ts";
import type { TasmotaClient } from "./client.ts";
import { type Device, readDevice, section } from "./device.ts";

/** How long an upgrade may take: the device downloads the firmware and restarts, maybe twice. */
export const DEFAULT_UPGRADE: VerifyOptions = { attempts: 100, intervalMs: 3000, tolerance: 0 };

export interface Firmware {
  host: string;
  name: string;
  mac: string;
  version: string;
  hardware: string;
  /** Where `Upgrade` downloads from. */
  otaUrl: string;
}

export async function readFirmware(client: TasmotaClient, device: Device): Promise<Firmware> {
  const { OtaUrl } = await client.command("OtaUrl");
  const { host, name, mac, version, hardware } = device;
  return {
    host,
    name,
    mac,
    version,
    hardware,
    otaUrl: typeof OtaUrl === "string" ? OtaUrl : "unknown",
  };
}

export const stampNow = (): string => new Date().toISOString().replaceAll(":", "-");

/** Saves the configuration dump of a device, which holds its Wi-Fi and MQTT passwords. */
export async function backupConfig(
  client: TasmotaClient,
  device: Device,
  dir: string,
): Promise<{ file: string; bytes: number }> {
  const data = await client.download("dl");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const safe = `${device.name}_${device.host}`.replace(/[^A-Za-z0-9.-]/g, "_");
  const file = join(dir, `${safe}.dmp`);
  await writeFile(file, data, { flag: "wx", mode: 0o600 });
  return { file, bytes: data.length };
}

async function uptime(client: TasmotaClient): Promise<number> {
  const value = section(await client.command("Status 11"), "StatusSTS").UptimeSec;
  if (typeof value !== "number") throw new Error("cannot read the uptime");
  return value;
}

/** Installs the firmware at the device's OtaUrl and returns the version it then runs. */
export async function upgrade(client: TasmotaClient, verify: VerifyOptions): Promise<string> {
  const before = await uptime(client);
  await client.command("Upgrade 1");
  for (let attempt = 1; attempt <= verify.attempts; attempt++) {
    await sleep(verify.intervalMs);
    try {
      const now = await uptime(client);
      if (now >= before && now >= (attempt * verify.intervalMs) / 1000) continue;
      const version = (await readDevice(client))?.version;
      // Small devices restart twice and run a minimal firmware in between.
      if (version && !version.includes("minimal")) return version;
    } catch {
      // Not reachable while it restarts.
    }
  }
  throw new Error("has not restarted with the new firmware, check the device");
}
