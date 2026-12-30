import { connect } from "node:net";
import { AuthRequiredError, type ClientOptions, section, TasmotaClient } from "./client.ts";
import { mapLimit } from "./pool.ts";

export { section };

const SCAN_CONCURRENCY = 64;
const CONNECT_TIMEOUT_MS = 2500;

/** A measured value; devices with several channels or phases report one per channel. */
export type Reading = number | number[];

export const valueAt = (reading: Reading | undefined, channel: number): number | undefined =>
  Array.isArray(reading) ? reading[channel - 1] : reading;

export const channelsOf = ({ voltage, current, power }: Device): number =>
  Math.max(1, ...[voltage, current, power].map((r) => (Array.isArray(r) ? r.length : 1)));

export interface Device {
  host: string;
  name: string;
  mac: string;
  version: string;
  hardware: string;
  /** Volt; undefined without energy metering. */
  voltage: Reading | undefined;
  /** Ampere. */
  current?: Reading;
  /** Watt. */
  power?: Reading;
  /** Hertz. */
  frequency?: Reading;
  /** Energy of today in kWh. */
  today?: Reading;
  /** Energy since the last reset in kWh. */
  total?: Reading;
}

export interface ScanResult {
  devices: Device[];
  /** Tasmota devices that refused access because of a web password. */
  locked: string[];
  /** Hosts that accept connections but did not answer in time. */
  timedOut: string[];
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const reading = (value: unknown): Reading | undefined => {
  if (typeof value === "number") return value;
  if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "number")) {
    return value;
  }
  return undefined;
};

export async function readValue(
  client: TasmotaClient,
  field: "voltage" | "current" | "power" | "frequency",
): Promise<Reading | undefined> {
  const status = await client.command("Status 10");
  const energy = section(section(status, "StatusSNS"), "ENERGY");
  return reading(energy[`${field[0]?.toUpperCase()}${field.slice(1)}`]);
}

/** Reads a device; undefined if the host answers but is not a Tasmota device. */
export async function readDevice(client: TasmotaClient): Promise<Device | undefined> {
  const status = await client.command("Status 0");
  const firmware = section(status, "StatusFWR");
  const version = text(firmware.Version);
  if (!version) return undefined;
  const energy = section(section(status, "StatusSNS"), "ENERGY");
  return {
    host: client.host,
    name: text(section(status, "Status").DeviceName) || client.host,
    mac: text(section(status, "StatusNET").Mac),
    version,
    hardware: text(firmware.Hardware),
    voltage: reading(energy.Voltage),
    current: reading(energy.Current),
    power: reading(energy.Power),
    frequency: reading(energy.Frequency),
    today: reading(energy.Today),
    total: reading(energy.Total),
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
