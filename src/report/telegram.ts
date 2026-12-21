/**
 * Telegram sender with an atomic sent-state file (runs/report-state.json), so a restart or retry never sends
 * the same day's morning report twice.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import type { RunLog } from "../ledger/ledger.ts";
import { resolveRootDir, resolveWithin } from "../safety/paths.ts";
import { scrub } from "../safety/scrub.ts";
import type { Fetch } from "../tools/sonar.ts";

export interface TelegramConfig {
  readonly botToken: string;
  readonly chatId: string;
  readonly fetch?: Fetch;
}

export interface SentRecord {
  readonly status: "sent";
  readonly sentAt: string;
  readonly messageId?: number;
  readonly reportFile: string;
}

export type TelegramSendResult =
  | { readonly status: "sent"; readonly messageId?: number }
  | { readonly status: "already_sent"; readonly sentAt: string }
  | { readonly status: "not_checked"; readonly reason: string };

export const reportStateFile = (runsDir: string) => resolveWithin(resolveRootDir(runsDir), "report-state.json");

async function readState(runsDir: string): Promise<Record<string, SentRecord>> {
  try {
    return JSON.parse(await readFile(reportStateFile(runsDir), "utf8")) as Record<string, SentRecord>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

async function writeState(runsDir: string, state: Record<string, SentRecord>): Promise<void> {
  const safeRunsDir = resolveRootDir(runsDir);
  await mkdir(safeRunsDir, { recursive: true });
  const file = resolveWithin(safeRunsDir, "report-state.json");
  const tmp = resolveWithin(safeRunsDir, `report-state.json.${process.pid}.${Date.now()}.tmp`);
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`);
  await rename(tmp, file);
}

/** Sends `text` to Telegram via sendMessage. Truncates past Telegram's 4096-char cap. */
export async function sendTelegramMessage(config: TelegramConfig, text: string): Promise<{ readonly messageId?: number }> {
  const fetcher = config.fetch ?? fetch;
  const safeText = scrub(text).slice(0, 4096);
  const res = await fetcher(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: config.chatId, text: safeText }),
    signal: AbortSignal.timeout(20_000)
  });
  if (!res.ok) throw new Error(`Telegram sendMessage answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = (await res.json()) as { ok?: boolean; result?: { message_id?: number } };
  if (body.ok === false) throw new Error("Telegram sendMessage returned ok=false");
  return body.result?.message_id !== undefined ? { messageId: body.result.message_id } : {};
}

export async function sendReportOnce(
  runsDir: string,
  date: string,
  reportFile: string,
  text: string,
  telegram: TelegramConfig | undefined,
  deps: { readonly log?: RunLog; readonly now?: () => Date } = {}
): Promise<TelegramSendResult> {
  const state = await readState(runsDir);
  const existing = state[date];
  if (existing?.status === "sent") return { status: "already_sent", sentAt: existing.sentAt };
  if (!telegram) return { status: "not_checked", reason: "TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set" };

  const sent = await sendTelegramMessage(telegram, text);
  const sentAt = (deps.now?.() ?? new Date()).toISOString();
  state[date] = { status: "sent", sentAt, ...(sent.messageId !== undefined ? { messageId: sent.messageId } : {}), reportFile };
  await writeState(runsDir, state);
  await deps.log?.append({ event: "report.sent", date, ...(sent.messageId !== undefined ? { messageId: sent.messageId } : {}), reportFile });
  return { status: "sent", ...(sent.messageId !== undefined ? { messageId: sent.messageId } : {}) };
}
