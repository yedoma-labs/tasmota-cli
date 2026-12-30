export type Json = Record<string, unknown>;

export interface ClientOptions {
  timeoutMs: number;
  user?: string;
  password?: string;
}

export class AuthRequiredError extends Error {}

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Nested object of a Tasmota response, or an empty object if it is missing. */
export const section = (json: Json, key: string): Json => {
  const value = json[key];
  return isObject(value) ? value : {};
};

/** Runs one Tasmota command through the HTTP API (`/cm?cmnd=…`). */
export class TasmotaClient {
  readonly host: string;
  readonly #options: ClientOptions;

  constructor(host: string, options: ClientOptions) {
    this.host = host;
    this.#options = options;
  }

  async command(command: string): Promise<Json> {
    const params = new URLSearchParams({ cmnd: command });
    let json = await this.#request(params);
    // Credentials only go to hosts that ask for them the way Tasmota does.
    if ("WARNING" in json && this.#options.password) {
      params.set("user", this.#options.user ?? "admin");
      params.set("password", this.#options.password);
      json = await this.#request(params);
    }
    if ("WARNING" in json) throw new AuthRequiredError("web password missing or wrong");
    return json;
  }

  /** Downloads a file of the web interface, such as the configuration at `/dl`. */
  async download(path: string): Promise<Uint8Array> {
    const url = `http://${this.host}/${path}`;
    // Newer firmware only answers requests that come from its own pages.
    const headers: Record<string, string> = { Referer: `http://${this.host}/` };
    const get = () =>
      fetch(url, {
        headers,
        signal: AbortSignal.timeout(this.#options.timeoutMs),
        redirect: "error",
      });
    let response = await get();
    // Credentials only go to hosts that ask for them.
    if (response.status === 401 && this.#options.password) {
      const login = `${this.#options.user ?? "admin"}:${this.#options.password}`;
      headers.Authorization = `Basic ${Buffer.from(login).toString("base64")}`;
      response = await get();
    }
    if (response.status === 401) throw new AuthRequiredError("web password missing or wrong");
    const type = response.headers.get("content-type") ?? "";
    if (response.status !== 200 || !type.startsWith("application/octet-stream")) {
      throw new Error("the device did not offer the file");
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  async #request(params: URLSearchParams): Promise<Json> {
    const response = await fetch(`http://${this.host}/cm?${params}`, {
      signal: AbortSignal.timeout(this.#options.timeoutMs),
      redirect: "error",
    });
    const json: unknown = await response.json();
    if (!isObject(json)) throw new Error("unexpected response");
    return json;
  }
}
