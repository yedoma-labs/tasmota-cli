import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

export interface FakeOptions {
  name?: string;
  mac?: string;
  /** Voltage at the current calibration; null for a device without metering. */
  voltage?: number | null;
  voltageCal?: number;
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
  const state = { voltageCal: options.voltageCal ?? 220 };
  const factor = (voltage ?? 0) / state.voltageCal;
  const commands: string[] = [];
  const urls: string[] = [];

  const answer = (command: string): unknown => {
    const [verb, value] = command.split(" ");
    const energy =
      voltage === null ? {} : { ENERGY: { Voltage: Math.round(state.voltageCal * factor) } };
    if (command === "Status 0") {
      return {
        Status: { DeviceName: name },
        StatusFWR: { Version: "16.1.0" },
        StatusNET: { Mac: mac },
        StatusSNS: energy,
      };
    }
    if (command === "Status 10") return { StatusSNS: energy };
    if (verb === "VoltageSet") {
      if (!options.stuck) state.voltageCal = Math.round(Number(value) / factor);
      return { VoltageSetCal: state.voltageCal };
    }
    if (verb === "VoltageCal") {
      if (value && !options.stuck) state.voltageCal = Number(value);
      return { VoltageCal: state.voltageCal };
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
