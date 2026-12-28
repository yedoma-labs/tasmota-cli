import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";

const MIN_PREFIX = 22;

const toNumber = (ip: string): number => {
  const parts = ip.split(".");
  const valid = parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
  if (!valid) throw new Error(`Invalid IPv4 address: ${ip}`);
  return parts.reduce((acc, part) => acc * 256 + Number(part), 0);
};

const toIp = (n: number): string => [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join(".");

/** All usable host addresses of a CIDR block, without network and broadcast address. */
export function hostsInSubnet(cidr: string): string[] {
  const [ip = "", rawPrefix = ""] = cidr.split("/");
  const prefix = Number(rawPrefix);
  if (!/^\d{1,2}$/.test(rawPrefix) || prefix < MIN_PREFIX || prefix > 30) {
    throw new Error(`Subnet "${cidr}" must look like a.b.c.d/${MIN_PREFIX} to a.b.c.d/30`);
  }
  const size = 2 ** (32 - prefix);
  const base = Math.floor(toNumber(ip) / size) * size;
  return Array.from({ length: size - 2 }, (_, i) => toIp(base + i + 1));
}

const isPrivate = (ip: string): boolean => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

/** CIDR of the first private IPv4 network this machine is connected to. */
export function detectSubnet(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string {
  for (const info of Object.values(interfaces).flatMap((list) => list ?? [])) {
    if (info.family === "IPv4" && !info.internal && isPrivate(info.address) && info.cidr) {
      return info.cidr;
    }
  }
  throw new Error("No private IPv4 network found, please pass --subnet");
}
