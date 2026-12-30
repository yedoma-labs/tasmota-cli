import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

export interface FakeOptions {
  name?: string;
  mac?: string;
  /** Voltage at the current calibration; null for a device without metering. */
  voltage?: number | null;
  voltageCal?: number;
  /** Ampere and watt at the current calibration; without them the device reports neither. */
  current?: number;
  power?: number;
  password?: string;
  /** Accepts VoltageSet without applying it. */
  stuck?: boolean;
  /** Never answers requests. */
  silent?: boolean;
  /** Raw body for hosts that are not Tasmota devices. */
  body?: string;
}

/** Local HTTP server that behaves like the Tasmota command API. */
export async function fakeTasmota(t: TestContext, options: FakeOptions = {}) {
  const { name = "Lamp", mac = "02:00:00:00:00:01", voltage = 34, password } = options;
  const state = { voltageCal: options.voltageCal ?? 220, currentCal: 3000, powerCal: 12000 };
  // Each reading is proportional to its calibration value, as on a real device.
  const meters = [
    { name: "Voltage", key: "voltageCal", factor: (voltage ?? 0) / state.voltageCal },
    { name: "Current", key: "currentCal", factor: (options.current ?? 0) / state.currentCal },
    { name: "Power", key: "powerCal", factor: (options.power ?? 0) / state.powerCal },
  ] as const;
  const commands: string[] = [];
  const urls: string[] = [];

  const energyNow = () => {
    if (voltage === null) return {};
    const readings: Record<string, number> = {};
    for (const { name, key, factor } of meters) {
      if (name === "Voltage") readings[name] = Math.round(state[key] * factor);
      else if (factor > 0) readings[name] = Math.round(state[key] * factor * 1000) / 1000;
    }
    if (options.power !== undefined) Object.assign(readings, { Today: 0.25, Total: 12.5 });
    return { ENERGY: readings };
  };

  const answer = (command: string): unknown => {
    const [verb, value] = command.split(" ");
    const energy = energyNow();
    if (command === "Status 0") {
      return {
        Status: { DeviceName: name },
        StatusFWR: { Version: "16.1.0" },
        StatusNET: { Mac: mac },
        StatusSNS: energy,
      };
    }
    if (command === "Status 10") return { StatusSNS: energy };
    for (const meter of meters) {
      // CurrentSet takes milliampere while the device reports ampere.
      const divisor = meter.name === "Current" ? 1000 : 1;
      if (verb === `${meter.name}Set`) {
        const wanted = Number(value) / divisor;
        if (!options.stuck) state[meter.key] = Math.round(wanted / meter.factor);
        return { [`${meter.name}SetCal`]: state[meter.key] };
      }
      if (verb === `${meter.name}Cal`) {
        if (value && !options.stuck) state[meter.key] = Number(value);
        return { [`${meter.name}Cal`]: state[meter.key] };
      }
    }
    return { Command: "Unknown" };
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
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
    state,
    commands,
    urls,
  };
}
