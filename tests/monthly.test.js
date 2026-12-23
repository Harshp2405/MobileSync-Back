import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import nodemailer from "nodemailer";
import { entities } from "./fixtures.js";
import { deliver, dueMonth, mailConfig } from "../Utils/monthlyDelivery.js";
import { loadReport } from "../Utils/monthlyReport.js";

test("IST cutoff handles leap years, short months and year rollover", () => {
  for (const day of ["2026-02-28", "2028-02-29", "2026-04-30", "2026-12-31"]) {
    assert.equal(dueMonth(new Date(`${day}T18:25:00Z`)), day.slice(0, 7));
    assert.equal(dueMonth(new Date(`${day}T18:30:00Z`)), null);
  }
  assert.equal(dueMonth(new Date("2028-02-28T18:25:00Z")), null);
  assert.equal(dueMonth(new Date("2026-12-30T18:25:00Z")), null);
});

const env = {
  REPORT_SINGLE_OWNER: "true", REPORT_FROM_EMAIL: "reports@example.org",
  REPORT_TO_EMAIL: "owner@example.org", SMTP_APP_PASSWORD: "test password",
};
test("rejects unconfirmed ownership and multiple recipients", () => {
  assert.throws(() => mailConfig({ ...env, REPORT_SINGLE_OWNER: "" }), /confirmation/);
  assert.throws(() => mailConfig({ ...env, REPORT_TO_EMAIL: "a@example.org,b@example.org" }), /one email/);
  assert.throws(() => mailConfig({ ...env, SMTP_APP_PASSWORD: "" }), /SMTP_APP_PASSWORD/);
  assert.deepEqual(mailConfig(env).smtp, {
    host: "smtp.gmail.com", port: 465, secure: true,
    auth: { user: env.REPORT_FROM_EMAIL, pass: "testpassword" },
  });
});

function ledger() {
  return {
    async updateOne(filter, update) {
      if (update.$set) Object.assign(this.row, update.$set);
      if (this.row) return { upsertedCount: 0 };
      this.row = { ...filter, ...update.$setOnInsert };
      return { upsertedCount: 1 };
    },
    async findOne() { return this.row; },
  };
}

test("month-filtered PDF and workbook sent together once with current balances", async t => {
  for (const { Model, data, table } of entities) {
    t.mock.method(Model, "find", filter => {
      if (table !== "accounts") assert.deepEqual(filter, { month: "2026-11" });
      return { sort() { return this; }, lean: () => [{ ...data }] };
    });
    t.mock.method(Model, "aggregate", ([stage]) => {
      const field = stage.$group._id.slice(1);
      return [{ _id: data[field], amount: data.amount }];
    });
  }
  const report = await loadReport("2026-11");
  const history = ledger();
  const offline = nodemailer.createTransport({ streamTransport: true, buffer: true });
  let mime;
  const sendMail = t.mock.fn(async message => {
    const result = await offline.sendMail(message);
    mime = result.message.toString();
    assert.deepEqual(result.envelope.to, [env.REPORT_TO_EMAIL]);
    return { accepted: result.envelope.to, messageId: result.messageId };
  });
  await deliver(report, mailConfig(env), history, { sendMail });
  await deliver(report, mailConfig(env), history, { sendMail });
  assert.equal(sendMail.mock.calls.length, 1);
  assert.equal(history.row.status, "accepted");
  const [pdf, excel] = mime.split(/^--[^\r\n]+/m)
    .filter(part => /Content-Disposition: attachment/i.test(part))
    .map(part => Buffer.from(part.split(/\r?\n\r?\n/)[1], "base64"));
  assert.match(pdf.toString("latin1"), /^%PDF-.*%%EOF\s*$/s);
  const book = await new ExcelJS.Workbook().xlsx.load(excel);
  assert.deepEqual(book.worksheets.map(sheet => sheet.name), ["Summary", "Expenses", "Fuel", "Income", "Accounts"]);
  assert.equal(book.getWorksheet("Summary").getCell("B6").value, 1374.5);
  assert.equal(book.getWorksheet("Accounts").getCell("D2").value, 974.5);
  assert.equal(book.getWorksheet("Fuel").getCell("F2").value, 500);
});

test("failed sends are not marked accepted or blindly repeated", async t => {
  const report = { month: "2026-12", expenses: [], income: [], fuel: [], accounts: [] };
  const history = ledger();
  const sendMail = t.mock.fn(async () => { throw Object.assign(new Error("Rejected"), { responseCode: 550 }); });
  await assert.rejects(deliver(report, mailConfig(env), history, { sendMail }), /Rejected/);
  assert.equal(history.row.status, "failed");
  assert.equal(history.row.smtpStatus, 550);
  await assert.rejects(deliver(report, mailConfig(env), history, { sendMail }), /previous delivery/);
  assert.equal(sendMail.mock.calls.length, 1);
});

test("ambiguous SMTP disconnect keeps the month reserved", async () => {
  const report = { month: "2026-12", expenses: [], income: [], fuel: [], accounts: [] };
  const history = ledger();
  const transport = { async sendMail() { throw new Error("Disconnected"); } };
  await assert.rejects(deliver(report, mailConfig(env), history, transport), /Disconnected/);
  assert.equal(history.row.status, "sending");
  await assert.rejects(deliver(report, mailConfig(env), history, transport), /previous delivery/);
});
