import assert from "node:assert/strict";
import type { NetworkInterfaceInfo } from "node:os";
import { test } from "node:test";
import { detectSubnet, hostsInSubnet } from "../src/network.ts";
import { mapLimit } from "../src/pool.ts";

const ipv4 = (address: string, internal = false): NetworkInterfaceInfo => ({
  address,
  internal,
  family: "IPv4",
  netmask: "255.255.255.0",
  mac: "02:00:00:00:00:00",
  cidr: `${address}/24`,
});

test("lists hosts without network and broadcast address", () => {
  const hosts = hostsInSubnet("192.168.1.77/24");
  assert.equal(hosts.length, 254);
  assert.equal(hosts[0], "192.168.1.1");
  assert.equal(hosts.at(-1), "192.168.1.254");
  assert.deepEqual(hostsInSubnet("10.0.0.5/30"), ["10.0.0.5", "10.0.0.6"]);
});

test("rejects invalid or oversized subnets", () => {
  for (const cidr of ["192.168.1.0", "10.0.0.0/8", "10.0.0.0/31", "300.1.1.1/24", "1.2.3/24"]) {
    assert.throws(() => hostsInSubnet(cidr), cidr);
  }
});

test("detects the first private network", () => {
  const interfaces = {
    lo0: [ipv4("127.0.0.1", true)],
    wan: [ipv4("203.0.113.4")],
    en0: [ipv4("172.16.4.9")],
  };
  assert.equal(detectSubnet(interfaces), "172.16.4.9/24");
  assert.throws(() => detectSubnet({ lo0: interfaces.lo0, down: undefined }), /--subnet/);
});

test("mapLimit keeps the order and respects the limit", async () => {
  let running = 0;
  let peak = 0;
  const result = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
    peak = Math.max(peak, ++running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return n * 2;
  });
  assert.deepEqual(result, [2, 4, 6, 8, 10]);
  assert.equal(peak, 2);
});
