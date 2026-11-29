import "server-only";
import { getSetting, setSetting, getSettings, getTemplate, mailboxes, categoriesFor, presetFor, seal, unseal, type Category } from "./config";
import { q, one } from "./db";
import { sendMail } from "./mailer";
import { render } from "./render";
import { SAMPLE } from "./sample";
import { logRun } from "./runs";
import { notify } from "./push";

/*
 * Inbox or spam? A sender can never look inside a lead's mailbox, so NEXGEN does what inbox-placement services do:
 * it regularly sends the real template (filled with made-up sample details) from each sending mailbox to "seed" inboxes
 * you own — a Gmail, your own domain, … — then logs in to those seed inboxes and finds which folder it landed in:
 * Inbox (and for Gmail: Primary, Promotions or Updates), Spam, or nowhere (blocked).
 * It only searches for the test's Message-ID; it never reads the seed mailbox's other mail.
 */

export interface Seed {
  email: string;
  password: string;
  imap_host: string;
  imap_port: number;
}

export async function seeds(): Promise<Seed[]> {
  const v = await getSetting<string>("secret:SEEDS");
  if (!v) return [];
  try {
    return JSON.parse(unseal(v)) as Seed[];
  } catch {
    return [];
  }
}

async function saveSeeds(list: Seed[]) {
  await setSetting("secret:SEEDS", seal(JSON.stringify(list)));
}

async function connect(s: Seed) {
  const { ImapFlow } = await import("imapflow");
  const c = new ImapFlow({
    host: s.imap_host,
    port: s.imap_port,
    secure: true,
    auth: { user: s.email, pass: s.password },
    logger: false,
    socketTimeout: 20_000,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
  });
  c.on("error", () => {});
  await c.connect();
  return c;
}

/** Add (or update) a seed inbox. Its login is tried first, so a wrong password is caught right away. */
export async function addSeed(input: { email: string; password: string; imap_host?: string; imap_port?: number }) {
  const email = input.email.trim().toLowerCase();
  const p = presetFor(email);
  const seed: Seed = { email, password: input.password, imap_host: input.imap_host?.trim() || p.imap_host, imap_port: Number(input.imap_port) || p.imap_port };
  try {
    const c = await connect(seed);
    await c.logout().catch(() => {});
  } catch (e) {
    const gmail = /gmail|googlemail/.test(email);
    throw new Error(
      gmail
        ? "Gmail refused the login. Use a Google App Password (Google Account → Security → 2-Step Verification on → App passwords), not your normal password, and make sure IMAP is on in Gmail settings."
        : `Couldn't sign in to ${seed.imap_host}: ${(e as Error).message}`,
    );
  }
  const list = (await seeds()).filter((x) => x.email !== email);
  await saveSeeds([...list, seed]);
}

export async function removeSeed(email: string) {
  await saveSeeds((await seeds()).filter((x) => x.email !== email.toLowerCase()));
}

const ZERO = "00000000-0000-0000-0000-000000000000";

/** Send a placement test from every sending mailbox to every seed inbox (at most every `placement_every_h` hours). */
export async function sendPlacementTests(force = false): Promise<string> {
  const list = await seeds();
  if (!list.length) return "no seed inboxes";
  const s = await getSettings();
  let sent = 0;
  for (const m of await mailboxes()) {
    const cats = await categoriesFor(m.email);
    if (!cats.length) continue;
    if (!force) {
      const last = await one<{ at: string | null }>(`select max(sent_at) as at from placement_tests where sender_email = $1`, [m.email.toLowerCase()]);
      if (last?.at && Date.now() - Date.parse(last.at) < s.placement_every_h * 3600_000) continue;
    }
    // Rotate through the mailbox's categories so each category's template gets tested.
    const n = await one<{ n: number }>(`select count(*) as n from placement_tests where sender_email = $1`, [m.email.toLowerCase()]);
    const cat = cats[Number(n?.n ?? 0) % cats.length] as Category;
    const tpl = await getTemplate("initial", cat);
    const subject = render(tpl.subject, SAMPLE[cat], s.sender_name);
    const body = render(tpl.body, SAMPLE[cat], s.sender_name);
    for (const seed of list) {
      if (seed.email === m.email.toLowerCase()) continue;
      try {
        const r = await sendMail({ to: seed.email, subject, body, leadId: ZERO, from: m });
        await q(`insert into placement_tests (sender_email, seed_email, category, message_id, status) values ($1, $2, $3, $4, 'pending')`, [
          m.email.toLowerCase(),
          seed.email,
          cat,
          r.messageId,
        ]);
        sent++;
      } catch (e) {
        await q(`insert into placement_tests (sender_email, seed_email, category, status, error, checked_at) values ($1, $2, $3, 'error', $4, now())`, [
          m.email.toLowerCase(),
          seed.email,
          cat,
          (e as Error).message.slice(0, 300),
        ]);
      }
    }
  }
  return sent ? `${sent} placement test${sent === 1 ? "" : "s"} sent` : "not due";
}

const SPAM_NAME = /(^|\/)(spam|junk|junk e-?mail|bulk|bulk mail)$/i;

/** Look for each waiting test in its seed inbox: Inbox, Spam, or not arrived yet (after 3 hours: missing). */
export async function checkPlacement(budgetMs = 20_000): Promise<string> {
  const t0 = Date.now();
  const pending = await q<{ id: string; sender_email: string; seed_email: string; message_id: string; sent_at: string }>(
    `select id, sender_email, seed_email, message_id, sent_at from placement_tests
     where status = 'pending' and sent_at < now() - interval '90 seconds' order by sent_at limit 20`,
  );
  if (!pending.length) return "nothing waiting";
  const list = await seeds();
  const done: string[] = [];
  for (const seedEmail of [...new Set(pending.map((p) => p.seed_email))]) {
    if (Date.now() - t0 > budgetMs) break;
    const seed = list.find((x) => x.email === seedEmail);
    const mine = pending.filter((p) => p.seed_email === seedEmail);
    if (!seed) {
      await q(`update placement_tests set status = 'error', error = 'Seed inbox removed', checked_at = now() where id = any($1)`, [mine.map((p) => p.id)]);
      continue;
    }
    let c;
    try {
      c = await connect(seed);
    } catch (e) {
      await logRun("send", false, `Placement check couldn't sign in to ${seed.email}: ${(e as Error).message}`);
      continue;
    }
    try {
      const boxes = await c.list();
      const inbox = "INBOX";
      const spam = boxes.find((b) => b.specialUse === "\\Junk")?.path ?? boxes.find((b) => SPAM_NAME.test(b.path))?.path ?? null;
      const gmail = /gmail\.com$/i.test(seed.imap_host);
      const find = async (path: string, id: string) => {
        await c!.mailboxOpen(path, { readOnly: true });
        const r = await c!.search({ header: { "message-id": id } }, { uid: true });
        return Array.isArray(r) && r.length > 0;
      };
      for (const t of mine) {
        if (Date.now() - t0 > budgetMs) break;
        const id = t.message_id.replace(/^<|>$/g, "");
        let result: string | null = null;
        let folder: string | null = null;
        if (await find(inbox, id)) {
          result = "inbox";
          folder = "Inbox";
          if (gmail) {
            // Gmail's tabs: Primary is best; Promotions/Updates are still the inbox but seen less.
            for (const tab of ["primary", "promotions", "updates", "social"]) {
              const r = await c.search({ gmraw: `rfc822msgid:${id} category:${tab}` }, { uid: true }).catch(() => []);
              if (Array.isArray(r) && r.length) {
                folder = `Inbox · ${tab[0].toUpperCase()}${tab.slice(1)}`;
                if (tab !== "primary") result = "tab";
                break;
              }
            }
          }
        } else if (spam && (await find(spam, id))) {
          result = "spam";
          folder = spam;
        } else if (Date.now() - Date.parse(t.sent_at) > 3 * 3600_000) {
          result = "missing";
          folder = null;
        }
        if (!result) continue; // not arrived yet — looked for again next minute
        await q(`update placement_tests set status = $2, folder = $3, checked_at = now() where id = $1`, [t.id, result, folder]);
        done.push(`${t.sender_email} → ${seed.email}: ${folder ?? result}`);
        if (result === "spam" || result === "missing") {
          const msg =
            result === "spam"
              ? `The test email from ${t.sender_email} landed in SPAM at ${seed.email}.`
              : `The test email from ${t.sender_email} never arrived at ${seed.email} (3 hours) — likely blocked.`;
          await logRun("send", false, msg);
          await notify({ title: result === "spam" ? "Landed in spam" : "Test email didn't arrive", body: msg, url: "/settings#placement", tag: `placement-${t.sender_email}` });
        } else await logRun("send", true, `Placement test: ${t.sender_email} → ${seed.email} landed in ${folder}`);
      }
    } finally {
      await c.logout().catch(() => {});
    }
  }
  return done.length ? done.join("; ") : "still arriving";
}

/** The latest result for every sending mailbox × seed inbox (shown in Settings and on Leads). */
export async function placementSummary() {
  return q<{ sender_email: string; seed_email: string; status: string; folder: string | null; sent_at: string; checked_at: string | null; category: string | null; error: string | null }>(
    `select distinct on (sender_email, seed_email) sender_email, seed_email, status, folder, sent_at, checked_at, category, error
     from placement_tests where sent_at > now() - interval '7 days' order by sender_email, seed_email, sent_at desc`,
  );
}
