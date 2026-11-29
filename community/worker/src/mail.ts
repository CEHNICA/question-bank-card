import type { Env } from "./env.ts";

const EMAIL_PATTERN = /^[a-z\d!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z\d!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i;

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim();
  return email.length <= 254 && email.indexOf("@") <= 64 && EMAIL_PATTERN.test(email) ? email : null;
}

export function recoveryEnabled(env: Env): boolean {
  return Boolean(env.RECOVERY_ORIGIN?.startsWith("https://") && normalizeEmail(env.RECOVERY_GMAIL)
    && (env.RECOVERY_GMAIL_APP_PASSWORD || env.RECOVERY_SEND));
}

function utf8Base64(value: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(value)));
}

export async function sendRecoveryMail(env: Env, to: string, subject: string, body: string): Promise<void> {
  if (env.RECOVERY_SEND) return env.RECOVERY_SEND(to, subject, body);

  const from = normalizeEmail(env.RECOVERY_GMAIL);
  const password = env.RECOVERY_GMAIL_APP_PASSWORD?.replace(/\s/g, "");
  if (!from || !password || !normalizeEmail(to)) throw new Error("Recovery mail is not configured");

  const { connect } = await import("cloudflare:sockets");
  const socket = connect({ hostname: "smtp.gmail.com", port: 465 }, { secureTransport: "on", allowHalfOpen: false });
  socket.closed.catch(() => undefined);
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffered = "";

  async function expect(...codes: string[]) {
    while (true) {
      const end = buffered.indexOf("\r\n");
      if (end < 0) {
        const { value, done } = await reader.read();
        if (done) throw new Error("SMTP connection ended");
        buffered += decoder.decode(value, { stream: true });
        if (buffered.length > 16_384) throw new Error("SMTP reply too long");
        continue;
      }
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 2);
      if (!codes.includes(line.slice(0, 3))) throw new Error("SMTP command rejected");
      if (line[3] === " " || line.length === 3) return;
      if (line[3] !== "-") throw new Error("Invalid SMTP reply");
    }
  }

  async function command(line: string, ...codes: string[]) {
    await writer.write(encoder.encode(line + "\r\n"));
    await expect(...codes);
  }

  async function deliver() {
    await expect("220");
    await command("EHLO community.tiyouju.com", "250");
    await command("AUTH PLAIN " + utf8Base64(`\0${from}\0${password}`), "235");
    await command(`MAIL FROM:<${from}>`, "250");
    await command(`RCPT TO:<${to}>`, "250", "251");
    await command("DATA", "354");
    const message = [
      `From: =?UTF-8?B?${utf8Base64("题有据社区")}?= <${from}>`,
      `To: <${to}>`,
      `Subject: =?UTF-8?B?${utf8Base64(subject)}?=`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@tiyouju.com>`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      utf8Base64(body).match(/.{1,76}/g)?.join("\r\n") || "",
      ".",
    ].join("\r\n");
    await command(message, "250");
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      deliver(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("SMTP timeout")), 12_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    void socket.close().catch(() => undefined);
  }
}
