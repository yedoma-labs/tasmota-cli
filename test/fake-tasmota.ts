import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

export interface FakeOptions {
  name?: string;
  mac?: string;
  /** Voltage at the current calibration; null for a device without metering. An array per channel. */
  voltage?: number | number[] | null;
  voltageCal?: number;
  /** Readings at the current calibration; without them the device does not report them. */
  current?: number | number[];
  power?: number | number[];
  frequency?: number;
  password?: string;
  /** Accepts VoltageSet without applying it. */
  stuck?: boolean;
  /** Never answers requests. */
  silent?: boolean;
  /** Raw body for hosts that are not Tasmota devices. */
  body?: string;
  /** Version after `Upgrade 1`; without it the device does not restart. */
  upgradeTo?: string;
  /** Does not offer its configuration. */
  noConfig?: boolean;
}

export const CONFIG_DUMP = Buffer.from([0, 1, 2, 250, 251, 252, 10, 13]);

const METERS = ["Voltage", "Current", "Power", "Frequency"] as const;
type Meter = (typeof METERS)[number];
const DEFAULT_CAL = { Voltage: 220, Current: 3000, Power: 12000, Frequency: 2000 };

/** Local HTTP server that behaves like the Tasmota command API. */
export async function fakeTasmota(t: TestContext, options: FakeOptions = {}) {
  const { name = "Lamp", mac = "02:00:00:00:00:01", voltage = 34, password } = options;
  const base: Record<Meter, number | number[] | undefined> = {
    Voltage: voltage ?? undefined,
    Current: options.current,
    Power: options.power,
    Frequency: options.frequency,
  };
  const channels = Math.max(
    1,
    ...Object.values(base).map((v) => (Array.isArray(v) ? v.length : 1)),
  );
  // Tasmota keeps one calibration per channel for two channels, and a single one otherwise.
  const cals = Object.fromEntries(
    METERS.map((meter) => {
      const start =
        meter === "Voltage" ? (options.voltageCal ?? DEFAULT_CAL.Voltage) : DEFAULT_CAL[meter];
      return [meter, channels === 2 && meter !== "Frequency" ? [start, start] : [start]];
    }),
  ) as Record<Meter, number[]>;
  const initial = structuredClone(cals);
  const calOf = (meter: Meter) => (cals[meter].length > 1 ? [...cals[meter]] : cals[meter][0]);

  // Each reading is proportional to its calibration value, as on a real device.
  const readingOf = (meter: Meter) => {
    const value = base[meter];
    if (value === undefined) return undefined;
    const one = (at: number, channel: number) => {
      const i = Math.min(channel, cals[meter].length - 1);
      const scaled = (at * (cals[meter][i] ?? 0)) / (initial[meter][i] ?? 1);
      // Rounded as Tasmota does: whole volts, two decimals for hertz, three otherwise.
      const step = meter === "Voltage" ? 1 : meter === "Frequency" ? 100 : 1000;
      return Math.round(scaled * step) / step;
    };
    return Array.isArray(value) ? value.map(one) : one(value, 0);
  };

  const commands: string[] = [];
  const urls: string[] = [];
  let version = "16.1.0";
  let uptime = 1000;

  const energyNow = () => {
    if (voltage === null) return {};
    const readings: Record<string, unknown> = {};
    for (const meter of METERS) {
      const reading = readingOf(meter);
      if (reading !== undefined) readings[meter] = reading;
    }
    if (options.power !== undefined) Object.assign(readings, { Today: 0.25, Total: 12.5 });
    return { ENERGY: readings };
  };

  const answer = (command: string): unknown => {
    const [verb = "", value] = command.split(" ");
    const energy = energyNow();
    if (command === "Status 0") {
      return {
        Status: { DeviceName: name },
        StatusFWR: { Version: version, Hardware: "ESP8266EX" },
        StatusNET: { Mac: mac },
        StatusSNS: energy,
      };
    }
    if (command === "Status 10") return { StatusSNS: energy };
    if (command === "Status 11") return { StatusSTS: { UptimeSec: uptime } };
    if (command === "OtaUrl") return { OtaUrl: "http://ota.example/tasmota.bin.gz" };
    if (command === "Upgrade 1") {
      if (options.upgradeTo) {
        version = options.upgradeTo;
        uptime = 0;
      }
      return { Upgrade: "Version 16.1.0 from http://ota.example/tasmota.bin.gz" };
    }
    const match = /^(Voltage|Current|Power|Frequency)(Set|Cal)(\d?)$/.exec(verb);
    if (!match) return { Command: "Unknown" };
    const [, meter, kind, index] = match as unknown as [string, Meter, string, string];
    const channel = Number(index || 1) - 1;
    if (value && !options.stuck) {
      let next = Number(value);
      if (kind === "Set") {
        const at = base[meter];
        const measured = (Array.isArray(at) ? at[channel] : at) ?? 0;
        // CurrentSet takes milliampere while the device reports ampere.
        const wanted = next / (meter === "Current" ? 1000 : 1);
        next = Math.round((wanted / measured) * (initial[meter][channel] ?? 0));
      }
      cals[meter][channel] = next;
    }
    return { [`${meter}Cal`]: calOf(meter) };
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname === "/dl") {
      const login = `Basic ${Buffer.from(`admin:${password}`).toString("base64")}`;
      urls.push(url.pathname);
      if (password && request.headers.authorization !== login) {
        response.writeHead(401).end();
      } else if (
        options.noConfig ||
        request.headers.referer !== `http://${request.headers.host}/`
      ) {
        response.writeHead(200, { "content-type": "text/html" }).end("<html>");
      } else {
        response.writeHead(200, { "content-type": "application/octet-stream" }).end(CONFIG_DUMP);
      }
      return;
    }
    const command = url.searchParams.get("cmnd") ?? "";
    urls.push(url.search);
    if (options.silent) return;
    if (options.body !== undefined) {
      response.end(options.body);
    } else if (password && url.searchParams.get("password") !== password) {
      response.end(JSON.stringify({ WARNING: "Need user=<username>&password=<password>" }));
    } else {
      commands.push(command);
      response.end(JSON.stringify(answer(command)));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    host: `127.0.0.1:${(server.address() as AddressInfo).port}`,
    /** The calibration values: a number, or one per channel. */
    get state() {
      const { Voltage, Current, Power } = cals;
      const flat = (v: number[]) => (v.length > 1 ? [...v] : (v[0] as number));
      return { voltageCal: flat(Voltage), currentCal: flat(Current), powerCal: flat(Power) };
    },
    commands,
    urls,
  };
}
