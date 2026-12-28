# tasmota-tools

Find Tasmota devices on your local network and calibrate their voltage readings with `VoltageSet`. No runtime dependencies, requires Node 24 or later.

## Usage

```sh
git clone https://github.com/yedoma-labs/tasmota-tools.git
cd tasmota-tools
pnpm install

pnpm tasmota scan                       # list devices, read-only
pnpm tasmota calibrate --dry-run        # show what would change
pnpm tasmota calibrate                  # set all devices to 230 V
pnpm tasmota calibrate --voltage 234.5  # set all devices to a measured value
pnpm tasmota restore backups/<file>     # write the old calibration back
```

Use `--host` and `--exclude` to select devices and `--subnet 192.168.1.0/24` to search another network. `pnpm tasmota --help` lists all options.

If your devices have a web password, set `TASMOTA_PASSWORD` (and `TASMOTA_USER` if the user is not `admin`). Tasmota's HTTP API is unencrypted and takes the password as part of the URL, so only use it on a network you trust.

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

## Development

```sh
pnpm lint && pnpm typecheck && pnpm test
```

The tests run against a simulated Tasmota server, so no real devices are needed. Commits follow [Conventional Commits](https://www.conventionalcommits.org).

## License

[MIT](LICENSE)
