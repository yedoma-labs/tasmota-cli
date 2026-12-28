#!/usr/bin/env node
import { run } from "./app.ts";

process.exitCode = await run(process.argv.slice(2), { log: console.log, env: process.env });
