<div align="center">

# tasmota-cli

**Find your [Tasmota](https://tasmota.github.io/docs/) devices, make their energy readings right and keep them up to date.**
From the terminal, from scripts, or from your AI agent.

[![status](https://github.com/yedoma-labs/tasmota-cli/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yedoma-labs/tasmota-cli/actions/workflows/ci.yml)
[![release](https://img.shields.io/github/v/release/yedoma-labs/tasmota-cli)](https://github.com/yedoma-labs/tasmota-cli/releases/latest)
[![brew](https://img.shields.io/badge/dynamic/regex?url=https%3A%2F%2Fraw.githubusercontent.com%2Fyedoma-labs%2Fhomebrew-tap%2Fmain%2FFormula%2Ftasmota-cli.rb&search=download%2Fv(%5B0-9.%5D%2B)&replace=%241&prefix=v&label=brew&logo=homebrew&logoColor=white&color=FBB040)](https://github.com/yedoma-labs/homebrew-tap)
[![MCP](https://img.shields.io/badge/MCP-server-6E56CF)](docs/mcp.md)
![platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-555)
[![license](https://img.shields.io/github/license/yedoma-labs/tasmota-cli)](LICENSE)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Blood](https://img.shields.io/badge/Blood-0.0.26-8B0000)

</div>

Smart plugs with energy monitoring are rarely accurate out of the box. `tasmota-cli` scans your network, calibrates all of them at once, keeps a backup of every old value and can put it back.

```console
$ brew install yedoma-labs/tap/tasmota-cli
$ tasmota-cli scan
Searching 192.168.1.23/24 ...
192.168.1.40  Desk  16.1.0  233 V  0.183 A  38 W
192.168.1.41  Fridge  16.1.0  229 V  0.52 A  74 W
192.168.1.42  Hallway  16.1.0  no energy metering
3 device(s) found
```

## Features

- 🔎 **Finds devices by itself**: no list of addresses, no MQTT broker, no cloud.
- ⚡ **Calibrates voltage and frequency** on all devices at once, and **current and power** on a single one, also on two-channel devices.
- 🧰 **Looks after the fleet**: firmware versions at a glance, configuration backups and careful upgrades.
- 💾 **Backs up before it changes anything**, and restores only to the same device (checked by MAC).
- 🤖 **MCP server built in**, so Claude and other agents can use it, with a dry run by default.
- 📦 **One program, nothing to install besides it**, signed and notarized on macOS.
- 🔒 **Never switches relays.** The web password only goes to devices that ask for it.

## Install

**Homebrew** (macOS on Apple Silicon, Linux x64 and arm64):

```sh
brew install yedoma-labs/tap/tasmota-cli
brew upgrade tasmota-cli   # later
```

**Download** a program from the [latest release](https://github.com/yedoma-labs/tasmota-cli/releases/latest):

| System                                                               | File                          |
| -------------------------------------------------------------------- | ----------------------------- |
| Linux x86-64                                                         | `tasmota-cli-linux-x64`       |
| Linux arm64, including Raspberry Pi 3 and later with a 64-bit system | `tasmota-cli-linux-arm64`     |
| macOS 15 or later on Apple Silicon                                   | `tasmota-cli-macos-arm64`     |
| macOS 15 or later on Intel                                           | `tasmota-cli-macos-x64`       |
| Windows 10 or 11, x86-64 (experimental)                              | `tasmota-cli-windows-x64.exe` |

```sh
curl -fLO https://github.com/yedoma-labs/tasmota-cli/releases/latest/download/tasmota-cli-linux-x64
chmod +x tasmota-cli-linux-x64
./tasmota-cli-linux-x64 --help
```

`SHA256SUMS` lists the checksums. The macOS programs are signed with a Developer ID and notarized by Apple; macOS checks that online the first time they start.

**Node 24 or later** runs the single file `tasmota-cli.mjs`, for example on Macs with a system older than macOS 15:

```sh
curl -fLO https://github.com/yedoma-labs/tasmota-cli/releases/latest/download/tasmota-cli.mjs
node tasmota-cli.mjs --help
```

## Examples

### Look around

```sh
tasmota-cli scan                                  # the network of this machine
tasmota-cli scan --subnet 192.168.10.0/24         # another network
tasmota-cli scan --host 192.168.1.40              # one device
```

### Calibrate the voltage

230 V is only the nominal value. For good results measure your mains voltage with a multimeter and pass it.

```console
$ tasmota-cli calibrate --voltage 231.4 --dry-run
Searching 192.168.1.23/24 ...
- Hallway: skipped, no energy metering
~ Desk: 233 V -> 231.4 V
~ Fridge: 229 V -> 231.4 V
Dry run: 2 device(s) would be calibrated

$ tasmota-cli calibrate --voltage 231.4
Searching 192.168.1.23/24 ...
- Hallway: skipped, no energy metering
Backup: backups/voltage-2026-12-30T09-12-44.101Z.json
✓ Desk: 233 V -> 231 V (VoltageCal 1950 -> 1937)
✓ Fridge: 229 V -> 231 V (VoltageCal 1948 -> 1965)
2 calibrated, 0 failed
```

Leave one device alone with `--exclude 192.168.1.41`.

### Calibrate current and power

Plug in a load that stays constant, ideally an ohmic one of some tens of watts such as an incandescent lamp, and read a reference meter. The load differs from plug to plug, so this takes exactly one `--host`.

```console
$ tasmota-cli calibrate --host 192.168.1.40 --power 61.3 --current 265
Backup: backups/voltage-2026-12-30T09-20-02.554Z.json
✓ Desk: 0.251 A -> 0.265 A (CurrentCal 3000 -> 3167)
✓ Desk: 58 W -> 61 W (PowerCal 12000 -> 12621)
1 calibrated, 0 failed
```

`--current` is in milliampere, `--power` in watt. Add `--voltage` to calibrate all three in one go.

### Two channels and more

Devices with several channels or phases show one value per channel:

```console
$ tasmota-cli scan --host 192.168.1.50
192.168.1.50  Dual  16.1.0  230/230 V  0.2/0.4 A  40/80 W
1 device(s) found
$ tasmota-cli calibrate --host 192.168.1.50 --power 100 --channel 2
Backup: backups/voltage-2026-12-30T09-31-02.118Z.json
✓ Dual ch2: 80 W -> 100 W (PowerCal 12000 -> 15000)
1 calibrated, 0 failed
```

On two-channel devices `--current` and `--power` need `--channel`. Tasmota keeps only one calibration for devices with three or more phases, so they are shown but not calibrated.

### Calibrate the frequency

```sh
tasmota-cli calibrate --frequency 50      # for devices that report it
```

### Firmware and configuration

```console
$ tasmota-cli firmware
192.168.1.40  Desk  16.1.0  ESP8266EX  http://ota.tasmota.com/tasmota/release/tasmota.bin.gz

$ tasmota-cli backup-config
✓ Desk: backups/config-2026-12-30T09-40-11.502Z/Desk_192.168.1.40.dmp (4096 bytes)
1 saved, 0 failed

$ tasmota-cli upgrade --host 192.168.1.40 --dry-run
~ Desk: 16.1.0 would install http://ota.tasmota.com/tasmota/release/tasmota.bin.gz
Dry run: 1 device(s) would be upgraded

$ tasmota-cli upgrade --host 192.168.1.40
✓ Desk: backups/config-2026-12-30T09-41-55.014Z/Desk_192.168.1.40.dmp (4096 bytes)
✓ Desk: 16.1.0 -> 16.2.0
1 upgraded, 0 failed
```

`upgrade` needs `--host` or `--all`. It installs what each device's `OtaUrl` points at, saves the configuration first, goes one device at a time and **stops at the first failure**.

> [!WARNING]
> The configuration files contain the Wi-Fi and MQTT passwords of the device. Only you can read their folder (not on Windows); do not share or commit them. To restore one, use _Restore Configuration_ in the device's web interface.

### Go back

```sh
tasmota-cli restore backups/voltage-2026-12-30T09-12-44.101Z.json
```

### Use it in scripts

```sh
# Power draw of every plug, highest first
tasmota-cli scan --json | jq -r '.devices | sort_by(-(.power // 0))[] | "\(.power // "-") W  \(.name)"'
```

```json
{
  "devices": [
    {
      "host": "192.168.1.40",
      "name": "Desk",
      "mac": "02:00:00:00:00:40",
      "version": "16.1.0",
      "voltage": 231,
      "current": 0.183,
      "power": 38,
      "today": 0.41,
      "total": 118.7
    }
  ],
  "problems": []
}
```

Voltage in V, current in A, power in W, `today` and `total` in kWh. Readings a device does not report are left out.

### Ask your agent

```sh
claude mcp add tasmota -- tasmota-cli mcp
```

Then ask: _“Which plug uses the most power right now?”_ or _“My mains voltage is 231 V. Show me what calibrating would change.”_ Setup for other clients and all tools: [docs/mcp.md](docs/mcp.md).

## Options

| Option                | Meaning                                                                               |
| --------------------- | ------------------------------------------------------------------------------------- |
| `--voltage <V>`       | Target voltage, 100 to 260. Default 230 if neither `--current` nor `--power` is given |
| `--current <mA>`      | Measured current, 10 to 20000. Needs one `--host`                                     |
| `--power <W>`         | Measured power, 1 to 4000. Needs one `--host`                                         |
| `--frequency <Hz>`    | Mains frequency, 45 to 65                                                             |
| `--channel <n>`       | Only this channel of a two-channel device, 1 or 2                                     |
| `--all`               | `upgrade`: every device that is found                                                 |
| `--subnet <CIDR>`     | Network to search, `/22` to `/30`                                                     |
| `--host <address>`    | Only this device, can be repeated                                                     |
| `--exclude <address>` | Skip this device, can be repeated                                                     |
| `--dry-run`           | `calibrate`, `upgrade`: show what would change                                        |
| `--json`              | `scan`, `firmware`: print JSON                                                        |
| `--backup-dir <path>` | Where backups are stored, default `backups` (`mcp`: `~/.tasmota-cli/backups`)         |
| `--version`           | Show the version                                                                      |
| `--timeout <ms>`      | Time limit per request, default 15000                                                 |

The exit code is 0 for success, 1 if a device failed or is locked, and 2 for wrong usage.

## Web password

If your devices have one, set `TASMOTA_PASSWORD` (and `TASMOTA_USER` if the user is not `admin`). Tasmota's HTTP API is unencrypted and takes the password as part of the URL, so only use it on a network you trust.

## How calibrating works

1. It searches for Tasmota devices. Devices without single-phase energy metering are skipped.
2. It saves `VoltageCal`, and `CurrentCal` or `PowerCal` if they are about to change, before touching the first device.
3. It sends `VoltageSet`, `CurrentSet` or `PowerSet` and checks that the device then reports the value (±3 %).

## Development

The tool exists twice with the same commands, output and backup format: in TypeScript (`src/`, no runtime dependencies) and in [Blood](https://blood-lang.org) (`blood/`), from which the programs are built.

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm test   # against simulated devices, no hardware needed
pnpm tasmota scan                          # run from source
```

The Blood version needs Blood 0.0.26 and Clang 16 or later:

```sh
cd blood
blood check && blood lint && blood test
blood build -o ../dist/tasmota-cli
cd ..
TASMOTA_CLI_BIN=dist/tasmota-cli node --test test/blood.test.ts test/features.test.ts
```

Blood is in early pre-alpha without backward compatibility, so the compiler version is pinned in `blood/package.blood` and in the CI workflow. Change both together. A change in behaviour belongs in both versions and their tests.

Commits follow [Conventional Commits](https://www.conventionalcommits.org). A version tag on `main` starts a release, a push to `main` alone does not:

```sh
git tag v2.6.0 && git push origin v2.6.0
```

`fix` and `perf` raise the patch version, `feat` the minor version and breaking changes the major version. The version is written into the programs before they are built, so that they report it with `--version`.

## License

[MIT](LICENSE). Not affiliated with the Tasmota project.
