# Month-end email on Render

This optional job reads the **entire synced database**. Enable only for a
single owner, never for a database shared by unrelated users. It sends one
email with PDF and Excel attachments without opening the phone or mail app.
The web service and mobile draft button do not schedule or trigger it.

1. Push the backend changes. Create a separate [Render Cron Job](https://dashboard.render.com/cron/new)
   from the same repository and branch. Check Render's cron pricing before enabling.
2. Select Node (20.19+), build `npm ci --omit=dev`, command `npm run report:monthly`.
   For Docker use the existing Dockerfile and override Docker Command with
   `node MonthlyReport.js` instead of starting the web server.
3. Set schedule `25 18 28-31 * *` (UTC). This is 11:55 PM India time on days
   28-31. The script skips unless tomorrow is the first, including leap years.
4. Set these server-side environment variables on the cron job:
   - `MONGODB_URI`: same database as the sync server, including the database name.
   - `REPORT_SINGLE_OWNER`: `true` only after confirming ownership.
   - `REPORT_TO_EMAIL`: one authorized recipient address.
   - `REPORT_FROM_EMAIL`: sender address verified with Resend.
   - `RESEND_API_KEY`: Resend sending key. Never put it in the mobile bundle.
5. Deploy and check Runs. A manual run on the last day **sends immediately**,
   even before 11:55 PM, and consumes that month's send. On other days it skips.
   For offline checks run `node --test tests/monthly.test.js` (mock DB and email).

Monthly spending includes expenses and fuel. Savings subtract both from income.
Account balances are current, including all transfers. Only data synced before
the job reads MongoDB is included. A run delayed past midnight skips; there is
no automatic backfill. Sync the phone before the cutoff.

MongoDB `monthlyReportDeliveries` uses `YYYY-MM` as its unique document ID.
`accepted` means Resend accepted the message, not that it reached the inbox.
If a run fails with `sending` or `failed`, check Render and Resend logs before
retrying. Only if no message was accepted and no run is active, correct the
configuration, remove that month's failed claim and trigger again on the last
day. Do not clear an accepted or uncertain delivery.
