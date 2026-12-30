import { connect } from "node:net";
import { AuthRequiredError, type ClientOptions, section, TasmotaClient } from "./client.ts";
import { mapLimit } from "./pool.ts";

const SCAN_CONCURRENCY = 64;
const CONNECT_TIMEOUT_MS = 2500;

export interface Device {
  host: string;
  name: string;
  mac: string;
  version: string;
  /** Measured voltage; undefined without (single-phase) energy metering. */
  voltage: number | undefined;
  /** Ampere. */
  current?: number;
  /** Watt. */
  power?: number;
  /** Energy of today in kWh. */
  today?: number;
  /** Energy since the last reset in kWh. */
  total?: number;
}

export interface ScanResult {
  devices: Device[];
  /** Tasmota devices that refused access because of a web password. */
  locked: string[];
  /** Hosts that accept connections but did not answer in time. */
  timedOut: string[];
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const number = (value: unknown): number | undefined =>
  typeof value === "number" ? value : undefined;

export async function readValue(
  client: TasmotaClient,
  field: "voltage" | "current" | "power",
): Promise<number | undefined> {
  const status = await client.command("Status 10");
  const energy = section(section(status, "StatusSNS"), "ENERGY");
  return number(energy[`${field[0]?.toUpperCase()}${field.slice(1)}`]);
}

/** Reads a device; undefined if the host answers but is not a Tasmota device. */
export async function readDevice(client: TasmotaClient): Promise<Device | undefined> {
  const status = await client.command("Status 0");
  const version = text(section(status, "StatusFWR").Version);
  if (!version) return undefined;
  const energy = section(section(status, "StatusSNS"), "ENERGY");
  return {
    host: client.host,
    name: text(section(status, "Status").DeviceName) || client.host,
    mac: text(section(status, "StatusNET").Mac),
    version,
    voltage: number(energy.Voltage),
    current: number(energy.Current),
    power: number(energy.Power),
    today: number(energy.Today),
    total: number(energy.Total),
  };
}

/** Quick check whether something listens on the HTTP port, so unused addresses cost little time. */
function isListening(host: string): Promise<boolean> {
  const { hostname, port } = new URL(`http://${host}`);
  return new Promise((resolve) => {
    const socket = connect({ host: hostname, port: Number(port || 80) });
    const finish = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** Read-only search for Tasmota devices. Other web servers and unused addresses are ignored. */
export async function scan(hosts: readonly string[], options: ClientOptions): Promise<ScanResult> {
  const result: ScanResult = { devices: [], locked: [], timedOut: [] };
  await mapLimit(hosts, SCAN_CONCURRENCY, async (host) => {
    if (!(await isListening(host))) return;
    try {
      const device = await readDevice(new TasmotaClient(host, options));
      if (device) result.devices.push(device);
    } catch (error) {
      if (error instanceof AuthRequiredError) result.locked.push(host);
      else if (error instanceof Error && error.name === "TimeoutError") result.timedOut.push(host);
    }
  });
  const order = new Map(hosts.map((host, index) => [host, index]));
  result.devices.sort((a, b) => (order.get(a.host) ?? 0) - (order.get(b.host) ?? 0));
  return result;
}
