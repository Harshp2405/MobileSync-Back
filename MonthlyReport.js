import "dotenv/config";
import mongoose from "mongoose";
import { dueMonth, mailConfig, deliver } from "./Utils/monthlyDelivery.js";
import { loadReport } from "./Utils/monthlyReport.js";

const month = dueMonth(new Date());
if (!month) {
  console.log("Not the last day of the month in India; skipped.");
} else {
  const config = mailConfig(process.env);
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is required");
  try {
    await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false });
    const report = await loadReport(month);
    const history = mongoose.connection.db.collection("monthlyReportDeliveries");
    console.log(month, await deliver(report, config, history));
  } finally {
    await mongoose.disconnect();
  }
}
