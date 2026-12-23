import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import Account from "../Models/account.js";
import Expense from "../Models/expense.js";
import FuelLog from "../Models/fuelLog.js";
import Income from "../Models/income.js";
import Transfer from "../Models/transfer.js";

export async function loadReport(month) {
  const monthly = model => model.find({ month }).sort({ createdAt: 1, _id: 1 }).lean();
  const totals = (model, field) => model.aggregate([
    { $group: { _id: `$${field}`, amount: { $sum: "$amount" } } },
  ]);
  const [expenses, fuel, income, accounts, spent, earned, sent, received] = await Promise.all([
    monthly(Expense), monthly(FuelLog), monthly(Income), Account.find().lean(),
    totals(Expense, "accountName"), totals(Income, "accountName"),
    totals(Transfer, "fromAccountName"), totals(Transfer, "toAccountName"),
  ]);
  for (const account of accounts) {
    const amount = rows => rows.find(row => row._id === account.name)?.amount ?? 0;
    account.balance = account.initialBalance + amount(earned) - amount(spent) + amount(received) - amount(sent);
  }
  return { month, expenses, fuel, income, accounts };
}

export async function attachments({ month, expenses, fuel, income, accounts }) {
  const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
  const spending = sum(expenses, "amount");
  const petrol = sum(fuel, "totalCost");
  const earnings = sum(income, "amount");
  const summary = [
    ["Expenses", spending], ["Fuel", petrol], ["Total spending", spending + petrol],
    ["Income", earnings], ["Net savings", earnings - spending - petrol],
    ["Current account balances", sum(accounts, "balance")],
  ];
  const book = new ExcelJS.Workbook();
  const pdf = new PDFDocument({ size: "A4", margin: 42 });
  const chunks = [];
  const finished = new Promise((resolve, reject) => {
    pdf.on("data", chunk => chunks.push(chunk));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });
  pdf.fontSize(20).text(`Expense report | ${month} | INR`).moveDown();
  function section(name, columns, rows) {
    const sheet = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.columns = columns.map(header => ({
      header, width: 24, style: header.endsWith("(INR)") ? { numFmt: "#,##0.00" } : {},
    }));
    sheet.getRow(1).font = { bold: true };
    if (pdf.y > 720) pdf.addPage();
    pdf.fontSize(15).fillColor("#2457A5").text(name).moveDown(0.4);
    pdf.fontSize(10).fillColor("#202833");
    if (!rows.length) pdf.text("No entries");
    for (const row of rows) {
      sheet.addRow(row);
      const line = row.map((value, i) => {
        const money = columns[i].endsWith("(INR)");
        return `${columns[i]}: ${money ? value.toFixed(2) : value ?? "-"}`;
      }).join("  |  ");
      pdf.text(line).moveDown(0.65);
    }
    pdf.moveDown();
  }
  section("Summary", ["Measure", "Amount (INR)"], summary);
  section("Expenses", ["Date", "Title", "Amount (INR)", "Category", "Subcategory", "Account", "Method", "Description"],
    expenses.map(r => [r.date, r.title, r.amount, r.category, r.subcategory, r.accountName, r.method, r.description]));
  section("Fuel", ["Date", "Start km", "End km", "Litres", "Price/litre (INR)", "Cost (INR)", "Note"],
    fuel.map(r => [r.date, r.startKm, r.odometerKm, r.litres, r.pricePerLitre, r.totalCost, r.note]));
  section("Income", ["Date", "Title", "Amount (INR)", "Source", "Account", "Method", "Description"],
    income.map(r => [r.date, r.title, r.amount, r.source, r.accountName, r.method, r.description]));
  section("Accounts", ["Name", "Type", "Opening (INR)", "Current (INR)"],
    accounts.map(r => [r.name, r.type, r.initialBalance, r.balance]));
  pdf.end();
  const [document, workbook] = await Promise.all([finished, book.xlsx.writeBuffer()]);
  return [
    { filename: `Expense_Report_${month}.pdf`, content: document.toString("base64") },
    { filename: `Expense_Report_${month}.xlsx`, content: workbook.toString("base64") },
  ];
}
