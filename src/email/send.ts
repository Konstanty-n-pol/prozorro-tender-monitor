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

/** Sends one HTML e-mail to EMAIL_TO (several addresses: comma-separated). */
export async function sendEmail(subject: string, html: string): Promise<void> {
  if (!emailConfigured()) {
    throw new Error("SMTP_USER, SMTP_PASS and EMAIL_TO must be set");
  }
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST ?? "smtp.gmail.com",
    port: Number(process.env.SMTP_PORT ?? 465),
    secure: Number(process.env.SMTP_PORT ?? 465) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  await transport.sendMail({
    from: `Prozorro monitor <${process.env.SMTP_USER}>`,
    to: process.env.EMAIL_TO,
    subject,
    html: html.includes("<div") ? html : telegramHtmlToEmail(html),
  });
}
