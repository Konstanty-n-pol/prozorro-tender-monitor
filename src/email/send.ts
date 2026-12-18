import "dotenv/config";
import nodemailer from "nodemailer";

// Gmail: SMTP_USER = the full address, SMTP_PASS = a 16-character app password
// (Google account > Security > 2-Step Verification > App passwords), never the normal password.
export const emailConfigured = () =>
  Boolean(process.env.SMTP_USER && process.env.SMTP_PASS && process.env.EMAIL_TO);

/** The digest is written for Telegram (HTML with line breaks); e-mail needs <br>. */
export const telegramHtmlToEmail = (html: string) =>
  `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.45">${html
    .split("\n\n")
    .map((block) => `<p>${block.replace(/\n/g, "<br>")}</p>`)
    .join("")}</div>`;

export interface EmailAttachment {
  filename: string;
  content: Buffer;
}

/**
 * Sends one HTML e-mail to EMAIL_TO, or to `to` when given (several addresses: comma-separated).
 */
export async function sendEmail(
  subject: string,
  html: string,
  options: { to?: string; attachments?: EmailAttachment[] } = {},
): Promise<void> {
  const to = options.to || process.env.EMAIL_TO;
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS || !to) {
    throw new Error("SMTP_USER, SMTP_PASS and a recipient (EMAIL_TO) must be set");
  }
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST ?? "smtp.gmail.com",
    port: Number(process.env.SMTP_PORT ?? 465),
    secure: Number(process.env.SMTP_PORT ?? 465) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  await transport.sendMail({
    from: `Prozorro monitor <${process.env.SMTP_USER}>`,
    to,
    subject,
    html: html.includes("<div") ? html : telegramHtmlToEmail(html),
    attachments: options.attachments,
  });
}
