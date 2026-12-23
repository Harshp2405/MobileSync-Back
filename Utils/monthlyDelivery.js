import nodemailer from "nodemailer";
import { attachments } from "./monthlyReport.js";

export function dueMonth(now) {
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" });
  const today = date.format(now);
  const tomorrow = date.format(new Date(now.getTime() + 86400000));
  return tomorrow.endsWith("-01") ? today.slice(0, 7) : null;
}

export function mailConfig(env) {
  if (env.REPORT_SINGLE_OWNER !== "true") throw new Error("Single-owner database confirmation required");
  for (const key of ["REPORT_FROM_EMAIL", "REPORT_TO_EMAIL", "SMTP_APP_PASSWORD"]) {
    if (!env[key]?.trim()) throw new Error(`${key} is required`);
  }
  for (const key of ["REPORT_FROM_EMAIL", "REPORT_TO_EMAIL"]) {
    if (!/^[^\s,;<>@:]+@[^\s,;<>@:]+\.[^\s,;<>@:]+$/.test(env[key])) {
      throw new Error(`Set ${key} to one email address`);
    }
  }
  return {
    from: env.REPORT_FROM_EMAIL, to: env.REPORT_TO_EMAIL,
    smtp: {
      host: "smtp.gmail.com", port: 465, secure: true,
      auth: { user: env.REPORT_FROM_EMAIL, pass: env.SMTP_APP_PASSWORD.replace(/\s/g, "") },
    },
  };
}

export async function deliver(report, config, history, transport = nodemailer.createTransport(config.smtp)) {
  const { month } = report;
  const files = await attachments(report);
  // A unique month claim prevents concurrent sends and blocks ambiguous retries.
  const claim = await history.updateOne({ _id: month }, {
    $setOnInsert: { status: "sending", startedAt: new Date() },
  }, { upsert: true });
  if (!claim.upsertedCount) {
    const previous = await history.findOne({ _id: month });
    if (previous?.status === "accepted") return "Already accepted";
    throw new Error(`Check previous delivery for ${month} before retrying`);
  }
  let result;
  try {
    result = await transport.sendMail({
      from: config.from, to: [config.to], subject: `Expense report - ${month}`,
      text: `Your synced expense report for ${month} is attached as PDF and Excel.`,
      attachments: files.map(file => ({ ...file, encoding: "base64" })),
    });
  } catch (error) {
    if (error.responseCode >= 400) {
      await history.updateOne({ _id: month }, { $set: { status: "failed", smtpStatus: error.responseCode } });
    }
    // A connection loss after DATA can leave acceptance unknown. Keep the claim.
    throw error;
  }
  if (!result.accepted?.includes(config.to)) throw new Error("SMTP did not confirm recipient acceptance");
  await history.updateOne({ _id: month }, {
    $set: { status: "accepted", emailId: result.messageId, acceptedAt: new Date() },
  });
  return "Accepted by SMTP server";
}
