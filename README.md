# tasmota-cli

[![release](https://img.shields.io/github/v/release/yedoma-labs/tasmota-cli)](https://github.com/yedoma-labs/tasmota-cli/releases/latest)
[![license](https://img.shields.io/github/license/yedoma-labs/tasmota-cli)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Blood](https://img.shields.io/badge/Blood-0.0.26-8B0000)

A command line tool to find [Tasmota](https://tasmota.github.io/docs/) devices on your local network and calibrate their voltage readings with `VoltageSet`, for example smart plugs with energy monitoring. It scans your subnet, calibrates all devices at once, keeps a backup and can restore it. Written in TypeScript and in Blood, with native programs for Linux, Raspberry Pi, macOS and Windows.

## Download

The tool exists twice with the same commands and backup format: in TypeScript (`src/`) and in [Blood](https://blood-lang.org) (`blood/`). Every [release](https://github.com/yedoma-labs/tasmota-cli/releases/latest) contains both.

A native program that needs nothing else, built from the Blood version:

| System                                                               | File                          |
| -------------------------------------------------------------------- | ----------------------------- |
| Linux x86-64                                                         | `tasmota-cli-linux-x64`       |
| Linux arm64, including Raspberry Pi 3 and later with a 64-bit system | `tasmota-cli-linux-arm64`     |
| macOS 15 or later on Apple Silicon                                   | `tasmota-cli-macos-arm64`     |
| Windows 10 or 11, x86-64 (experimental)                              | `tasmota-cli-windows-x64.exe` |

```sh
curl -fLO https://github.com/yedoma-labs/tasmota-cli/releases/latest/download/tasmota-cli-linux-x64
chmod +x tasmota-cli-linux-x64
./tasmota-cli-linux-x64 --help
```

`SHA256SUMS` lists the checksums. The macOS program is not signed: if you download it with a browser, run `xattr -d com.apple.quarantine tasmota-cli-macos-arm64` once.

Or a single file that needs Node 24 or later:

```sh
curl -fLO https://github.com/yedoma-labs/tasmota-cli/releases/latest/download/tasmota-cli.mjs
node tasmota-cli.mjs --help
```

## Usage

To run it from source:

```sh
git clone https://github.com/yedoma-labs/tasmota-cli.git
cd tasmota-cli
pnpm install

pnpm tasmota scan                       # list devices, read-only
pnpm tasmota calibrate --dry-run        # show what would change
pnpm tasmota calibrate                  # set all devices to 230 V
pnpm tasmota calibrate --voltage 234.5  # set all devices to a measured value
pnpm tasmota restore backups/<file>     # write the old calibration back
```

Use `--host` and `--exclude` to select devices and `--subnet 192.168.1.0/24` to search another network. `pnpm tasmota --help` lists all options.

If your devices have a web password, set `TASMOTA_PASSWORD` (and `TASMOTA_USER` if the user is not `admin`). Tasmota's HTTP API is unencrypted and takes the password as part of the URL, so only use it on a network you trust.

The examples work with the native program too: replace `pnpm tasmota` with its file name.

## What calibrate does

1. It searches for Tasmota devices. Devices without single-phase energy metering are skipped.
2. It saves `VoltageCal` of every device to `backups/` before changing the first one.
3. It sends `VoltageSet` and checks that the device then reports the target voltage (±3 %).

Relays are never switched. The exit code is 1 if a device failed or is locked, and 2 for wrong usage.

230 V is only the nominal value, and the actual mains voltage is often a few volts off. For better accuracy, measure it with a suitable multimeter and pass the result as `--voltage`. Power and current (`PowerSet`, `CurrentSet`) are not calibrated.

## Project structure

| File                            | Purpose                        |
| ------------------------------- | ------------------------------ |
| `src/cli.ts`                    | Entry point                    |
| `src/app.ts`                    | Arguments, workflow and output |
| `src/calibration.ts`            | Calibrate, verify and restore  |
| `src/device.ts`                 | Detect and read devices        |
| `src/client.ts`                 | Tasmota HTTP API               |
| `src/backup.ts`                 | Backup files                   |
| `src/network.ts`, `src/pool.ts` | Subnets, limited concurrency   |
| `blood/`                        | The same tool written in Blood |

## Development

```sh
pnpm lint && pnpm typecheck && pnpm test
```

The tests run against a simulated Tasmota server, so no real devices are needed.

The Blood version needs [Blood](https://blood-lang.org) 0.0.26 and Clang 16 or later:

```sh
cd blood
blood check && blood lint && blood test
blood build -o ../dist/tasmota-cli
cd ..
TASMOTA_CLI_BIN=dist/tasmota-cli node --test test/blood.test.ts  # the same devices, against the program
```

Blood is in early pre-alpha without backward compatibility, so the compiler version is pinned in `blood/package.blood` and in the CI workflow. Change both together. A change in behaviour belongs in both versions and their tests.

Commits follow [Conventional Commits](https://www.conventionalcommits.org). Every push to `main` that passes the checks is released automatically: `fix` and `perf` raise the patch version, `feat` the minor version and breaking changes the major version. Other types do not trigger a release.

## License

[MIT](LICENSE)
