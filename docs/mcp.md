# MCP server

`tasmota-cli mcp` serves the tool to AI agents over the [Model Context Protocol](https://modelcontextprotocol.io) on standard input and output. It supports the stateless protocol `2026-07-28` and the handshake versions `2025-11-25` and `2025-06-18`.

The agent's client starts the program; it opens no port. It has to run on a machine in the same network as the devices.

## Setup

Claude Code:

```sh
claude mcp add tasmota -- tasmota-cli mcp
```

Claude Desktop and other clients that take a JSON configuration:

```json
{
  "mcpServers": {
    "tasmota": {
      "command": "/opt/homebrew/bin/tasmota-cli",
      "args": ["mcp"]
    }
  }
}
```

Use the full path (`which tasmota-cli`): desktop applications often do not see your shell's `PATH`.

Options after `mcp`: `--backup-dir <path>` (default `~/.tasmota-cli/backups`) and `--timeout <ms>`.

For devices with a web password, add `"env": { "TASMOTA_PASSWORD": "…" }` to the server entry. The configuration file then holds the password in plain text.

## Tools

| Tool            | Arguments                                                                                              | Changes devices                  |
| --------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `scan`          | `hosts`, `exclude`, `subnet`                                                                           | no                               |
| `firmware`      | `hosts`, `exclude`, `subnet`                                                                           | no                               |
| `calibrate`     | `voltage`, `current_ma`, `power_w`, `frequency_hz`, `channel`, `dry_run`, `hosts`, `exclude`, `subnet` | only with `dry_run: false`       |
| `list_backups`  | none                                                                                                   | no                               |
| `restore`       | `file`, `hosts`, `exclude`                                                                             | yes                              |
| `backup_config` | `hosts`, `exclude`, `subnet`                                                                           | no, writes files on this machine |
| `upgrade`       | `hosts` (required), `dry_run`                                                                          | only with `dry_run: false`       |

`file` of `restore` and `hosts` of `upgrade` are required, everything else is optional. `scan` and `firmware` return the same structure as with `--json` as `structuredContent`; the other tools return the lines the command line prints.

## Example

> **You:** My multimeter says 231 V. Are my plugs off?
>
> **Agent:** calls `calibrate` with `{"voltage": 231}`, a dry run
>
> ```
> ~ Desk: 233 V -> 231 V
> ~ Fridge: 229 V -> 231 V
> Dry run: 2 device(s) would be calibrated
> ```
>
> **You:** Fix them.
>
> **Agent:** calls `calibrate` with `{"voltage": 231, "dry_run": false}`

## Safety

An agent can be steered by text it reads, so the server limits what it can ask for:

- `calibrate` and `upgrade` are dry runs unless `dry_run` is `false`. A backup is written before the first change.
- `upgrade` only takes devices named one by one, installs from the address already set on the device and stops at the first failure.
- `backup_config` saves files that hold Wi-Fi and MQTT passwords; their content is never returned to the agent.
- `hosts`, `exclude` and `subnet` take private IPv4 addresses only, so the web password cannot be sent to a server on the internet.
- `restore` only reads files that are listed by `list_backups`.
- The password comes from the environment, never from the agent, and is not part of any output.
- There is no tool to switch relays or to send arbitrary Tasmota commands.

The tools are marked as read-only or destructive, so a client can ask you before it runs one. Let it ask for `calibrate`, `restore` and `upgrade`.
