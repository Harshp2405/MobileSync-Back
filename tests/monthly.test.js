import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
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
  REPORT_TO_EMAIL: "owner@example.org", RESEND_API_KEY: "test",
};
test("rejects unconfirmed ownership and multiple recipients", () => {
  assert.throws(() => mailConfig({ ...env, REPORT_SINGLE_OWNER: "" }), /confirmation/);
  assert.throws(() => mailConfig({ ...env, REPORT_TO_EMAIL: "a@example.org,b@example.org" }), /one email/);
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
  const send = t.mock.fn(async () => Response.json({ id: "test-id" }));
  await deliver(report, mailConfig(env), history, send);
  await deliver(report, mailConfig(env), history, send);
  assert.equal(send.mock.calls.length, 1);
  const body = JSON.parse(send.mock.calls[0].arguments[1].body);
  assert.deepEqual(body.to, [env.REPORT_TO_EMAIL]);
  const [pdf, excel] = body.attachments.map(file => Buffer.from(file.content, "base64"));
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
  const send = t.mock.fn(async () => new Response(null, { status: 503 }));
  await assert.rejects(deliver(report, mailConfig(env), history, send), /503/);
  assert.equal(history.row.status, "failed");
  await assert.rejects(deliver(report, mailConfig(env), history, send), /previous delivery/);
  assert.equal(send.mock.calls.length, 1);
});
