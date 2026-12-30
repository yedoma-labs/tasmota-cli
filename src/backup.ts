import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BackupEntry } from "./calibration.ts";

const isCal = (cal: unknown): boolean =>
  Number.isInteger(cal) || (Array.isArray(cal) && cal.length === 2 && cal.every(Number.isInteger));

const isEntry = (value: unknown): value is BackupEntry => {
  const entry = value as Partial<BackupEntry> | null;
  return (
    typeof entry?.host === "string" &&
    typeof entry.name === "string" &&
    typeof entry.mac === "string" &&
    isCal(entry.voltageCal) &&
    [entry.currentCal, entry.powerCal, entry.frequencyCal].every(
      (cal) => cal === undefined || isCal(cal),
    )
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
