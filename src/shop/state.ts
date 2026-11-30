import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

/** A UUID derived from a string: a stable idempotency key, so a retry of the same action reuses it. */
export function stableUuid(s: string): string {
  const h = createHash("sha256").update(s).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface Order {
  id: string;
  createdAt: string;
  items: { variantId: string; title: string; quantity: number; unitPrice: string }[]; // atomic USDC, as strings
  total: string; // atomic USDC
  payer: string;
  nonce: string; // the payment authorization's nonce: one order per payment
  transaction: string;
  network: string;
  refundToken: string; // returned to the buyer only; needed to ask for a refund
  shopOrder: string | null; // the order in the shop's own system, null until created
  status: "paid" | "refunded";
  refund?: { at: string; reason: string; transaction: string };
}

export interface Escalation {
  at: string;
  orderId: string;
  reason: string;
  why: string;
}

export interface ShopRecord {
  origin: string;
  code: string; // ownership code we issued
  verified: { method: string; at: string } | null;
  orders: Order[];
  escalations: Escalation[];
  lastSync: string | null;
  lastError: string | null;
  scores: { at: string; score: number; grade: string }[];
}

/** One directory per shop: shop.json (state), audit.jsonl (append-only), KILL (flag file). */
export class ShopState {
  readonly dir: string;
  record!: ShopRecord;
  private readonly dataDir: string;

  private constructor(dataDir: string, origin: string) {
    this.dataDir = dataDir;
    this.dir = join(dataDir, "shops", new URL(origin).host.replace(":", "_"));
  }

  static async open(dataDir: string, origin: string, newCode: () => string): Promise<ShopState> {
    const s = new ShopState(dataDir, origin);
    await mkdir(s.dir, { recursive: true });
    try {
      s.record = JSON.parse(await readFile(join(s.dir, "shop.json"), "utf8")) as ShopRecord;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      s.record = { origin, code: newCode(), verified: null, orders: [], escalations: [], lastSync: null, lastError: null, scores: [] };
      await s.save();
    }
    return s;
  }

  // shortcut: whole-file rewrite (atomic rename), fine for a demo shop's order count; move to SQLite past a few thousand orders
  async save(): Promise<void> {
    const tmp = join(this.dir, "shop.json.tmp");
    await writeFile(tmp, JSON.stringify(this.record, null, 1) + "\n");
    await rename(tmp, join(this.dir, "shop.json"));
  }

  /** Append-only audit trail: every decision with its inputs. Never rewritten. */
  async audit(event: string, data: Record<string, unknown>): Promise<void> {
    await appendFile(join(this.dir, "audit.jsonl"), JSON.stringify({ ts: new Date().toISOString(), event, ...data }) + "\n");
  }

  /** The last n audit events, newest first: the live view of what the shop decided and why. */
  async recent(n: number): Promise<Record<string, unknown>[]> {
    const text = await readFile(join(this.dir, "audit.jsonl"), "utf8").catch((err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? "" : Promise.reject(err)));
    return text.trim().split("\n").filter(Boolean).slice(-n).reverse().map((l) => JSON.parse(l) as Record<string, unknown>);
  }

  /** Kill switch: a flag file for this shop or for everything. Checked on every payable request and loop tick. */
  killed(): boolean {
    return existsSync(join(this.dir, "KILL")) || existsSync(join(this.dataDir, "KILL"));
  }

  async kill(on: boolean, by: string): Promise<void> {
    const flag = join(this.dir, "KILL");
    if (on) await writeFile(flag, `${new Date().toISOString()} ${by}\n`);
    else await rename(flag, join(this.dir, "KILL.cleared")).catch(() => {});
    await this.audit(on ? "kill_switch_on" : "kill_switch_off", { by });
  }
}
