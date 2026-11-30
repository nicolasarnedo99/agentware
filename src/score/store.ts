import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Report } from "./types.ts";

// One JSON file per shop, named after its host. The host comes from new URL(), so it cannot carry a path.
const file = (dir: string, origin: string) => join(dir, new URL(origin).host.replace(":", "_") + ".json");

export async function saveReport(dir: string, report: Report): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(file(dir, report.origin), JSON.stringify(report, null, 1) + "\n");
}

export async function loadReport(dir: string, origin: string): Promise<Report | null> {
  try {
    return JSON.parse(await readFile(file(dir, origin), "utf8")) as Report;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Every report in the given directories; a later directory wins for the same shop. Best score first. */
export async function listReports(dirs: string[]): Promise<Report[]> {
  const byOrigin = new Map<string, Report>();
  for (const dir of dirs) {
    const names = await readdir(dir).catch((err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? [] : Promise.reject(err)));
    for (const name of names.filter((n) => n.endsWith(".json"))) {
      const r = JSON.parse(await readFile(join(dir, name), "utf8")) as Report;
      byOrigin.set(r.origin, r);
    }
  }
  return [...byOrigin.values()].sort((a, b) => b.score - a.score || a.origin.localeCompare(b.origin));
}
