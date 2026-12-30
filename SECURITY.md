# Security Policy

## Supported Versions

Only the [latest release](https://github.com/yedoma-labs/tasmota-cli/releases/latest) receives fixes.

## Reporting a Vulnerability

Please report security issues privately with the ["Report a vulnerability"](https://github.com/yedoma-labs/tasmota-cli/security/advisories/new) form on GitHub. Do not open a public issue for security problems.

Please include:

- a description of the vulnerability
- steps to reproduce it
- the potential impact
- a suggested fix, if you have one

Remove passwords, IP and MAC addresses and Wi-Fi names from logs and backup files before you attach them.

Vulnerabilities in the Tasmota firmware itself belong to the [Tasmota project](https://github.com/arendst/Tasmota).

## Security Model

`tasmota-cli` is a command line tool for a local network that you own and trust.

- **Changes to devices:** `scan`, `firmware` and `backup-config` do not change devices. `calibrate` and `restore` only change the voltage, current, power and frequency calibration, and `upgrade` installs the firmware from the device's own `OtaUrl`. No command switches relays.
- **AI agents:** `tasmota-cli mcp` speaks on standard input and output and opens no port. Agents can only name private IPv4 addresses, `calibrate` and `upgrade` are dry runs unless told otherwise, and `restore` only reads listed backups. See [docs/mcp.md](docs/mcp.md).
- **Backups:** `calibrate` saves the old calibration before it changes the first device. `restore` checks the MAC address first, so a backup is not written to a different device by accident.
- **Credentials:** the web password is read from environment variables, is never written to backups, and is only sent to hosts that ask for it the way Tasmota does. HTTP redirects are not followed.
- **Dependencies:** the TypeScript version has no runtime dependencies. The Blood version links Blood's standard library and its `http`, `jsonrpc` and `mcp` packages into the program.

## Known Limitations

- **No encryption:** the Tasmota HTTP API uses plain HTTP and takes the password as part of the URL. Anyone who can read the network traffic can see it.
- **No device authentication:** a malicious host on the network can pretend to be a Tasmota device and ask for the password. On networks you do not fully trust, do not set `TASMOTA_PASSWORD`.
- **Blood is pre-alpha:** the native programs are built with [Blood](https://blood-lang.org), which is young and changes quickly. They do not use its unaudited TLS, because Tasmota is reached over plain HTTP. If you need a mature runtime, use `tasmota-cli.mjs`.
- **Configuration backups hold secrets:** the `.dmp` files of `backup-config` and `upgrade` contain the Wi-Fi and MQTT passwords of the devices. Their folder is closed to other users, except on Windows.
- **Backups contain network details:** the files in `backups/` list device names, IP and MAC addresses. Git ignores this folder, but take care when you share the files.
