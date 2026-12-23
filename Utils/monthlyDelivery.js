import { attachments } from "./monthlyReport.js";

export function dueMonth(now) {
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" });
  const today = date.format(now);
  const tomorrow = date.format(new Date(now.getTime() + 86400000));
  return tomorrow.endsWith("-01") ? today.slice(0, 7) : null;
}

export function mailConfig(env) {
  if (env.REPORT_SINGLE_OWNER !== "true") throw new Error("Single-owner database confirmation required");
  for (const key of ["REPORT_FROM_EMAIL", "REPORT_TO_EMAIL", "RESEND_API_KEY"]) {
    if (!env[key]?.trim()) throw new Error(`${key} is required`);
  }
  if (!/^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(env.REPORT_TO_EMAIL)) {
    throw new Error("Set REPORT_TO_EMAIL to one email address");
  }
  return { from: env.REPORT_FROM_EMAIL, to: env.REPORT_TO_EMAIL, key: env.RESEND_API_KEY };
}

export async function deliver(report, config, history, request = fetch) {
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
  const response = await request("https://api.resend.com/emails", {
    method: "POST",
    signal: AbortSignal.timeout(60000),
    headers: {
      Authorization: `Bearer ${config.key}`, "Content-Type": "application/json",
      "Idempotency-Key": `monthly-expenses/${month}`,
    },
    body: JSON.stringify({
      from: config.from, to: [config.to], subject: `Expense report - ${month}`,
      text: `Your synced expense report for ${month} is attached as PDF and Excel.`,
      attachments: files,
    }),
  });
  if (!response.ok) {
    await history.updateOne({ _id: month }, { $set: { status: "failed", httpStatus: response.status } });
    throw new Error(`Resend returned HTTP ${response.status}`);
  }
  const { id } = await response.json();
  if (!id) throw new Error("Resend did not confirm acceptance");
  await history.updateOne({ _id: month }, {
    $set: { status: "accepted", emailId: id, acceptedAt: new Date() },
  });
  return "Accepted by Resend";
}
