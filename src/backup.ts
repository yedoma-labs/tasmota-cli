import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BackupEntry } from "./calibration.ts";

const isEntry = (value: unknown): value is BackupEntry => {
  const entry = value as Partial<BackupEntry> | null;
  return (
    typeof entry?.host === "string" &&
    typeof entry.name === "string" &&
    typeof entry.mac === "string" &&
    Number.isInteger(entry.voltageCal) &&
    [entry.currentCal, entry.powerCal].every((cal) => cal === undefined || Number.isInteger(cal))
  );
};

export async function writeBackup(dir: string, entries: BackupEntry[]): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, `voltage-${new Date().toISOString().replaceAll(":", "-")}.json`);
  await writeFile(file, `${JSON.stringify(entries, null, 2)}\n`, { flag: "wx" });
  return file;
}

export async function readBackup(file: string): Promise<BackupEntry[]> {
  const data: unknown = JSON.parse(await readFile(file, "utf8"));
  if (!Array.isArray(data) || !data.every(isEntry)) throw new Error(`Not a valid backup: ${file}`);
  return data;
}
