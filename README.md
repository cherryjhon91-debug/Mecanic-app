# Black Gold Mechanic Works: garage system

Jobs, estimates, invoices, stock, staff and reports for the workshop, plus a public website and a customer portal. Built with Node.js, Express and SQLite.

## Run
1. Install Node.js 20 or newer (tested on 24).
2. In this folder run `npm install` once, then `npm start`.
3. Open `http://localhost:3000` (staff), `/website` (public) or `/portal` (customers).

## First-time setup
1. Sign in as `owner` and change the password. The first passwords are in `starter-passwords.json`, made on the first start and never put in Git; the screen reminds each person until they change theirs.
2. **Settings and backups:** enter the business name, address, GSTIN (only if registered), invoice prefix, usual SAC code and UPI ID.
3. **Inventory** and **Services and prices:** set prices, GST rates and HSN/SAC codes with your accountant.
4. **Staff**, then **Staff logins:** link each login to its staff record, so mechanics can check in and see their jobs.
5. **Settings and backups**, under **Website and bookings**: phone, WhatsApp, address, hours and map link for the public website, and the most bookings per day. (`public/site-config.js` is used only while all of these are empty.)
6. **Customers** and **Inventory** have **Import from Excel** (.xlsx or .csv). It shows a summary before saving, skips what is already there, and lists rows with problems.

| Role | Username | Can do |
|---|---|---|
| Owner | `owner` | Everything |
| Manager | `manager` | Workshop, customers, stock, billing, reports |
| Accountant | `accountant` | Billing, payments, purchases, expenses, salaries, reports |
| Mechanic | `mechanic` | Own and unassigned jobs, parts used, photos, checks, attendance. No customer details or job totals |

## How the money works
- Prices are entered before GST. GST is added only when a GSTIN is set and the type is Regular. Composition prints a Bill of Supply.
- Each part or service has its own GST rate. A discount is shared across the lines. The total is rounded to the rupee.
- Invoice numbers run in order for each financial year, for example `BG/26-27/0001`. A job has one active invoice.
- An invoice is never edited or deleted. Cancelling it makes a full credit note dated that day, and the job can then be invoiced again.
- Parts used on a job leave stock at once, and come back when the line is removed. Received purchases add stock at average cost.
- Have your accountant check the invoice format and the reports. This system does not file returns or make e-invoices or e-way bills.

## Everyday shortcuts
- **Counter sales:** sell parts or a quick service without a job card. Cancelling a sale returns the parts to stock and makes a credit note; refund the customer afterwards.
- **Service packages:** add a set of services and parts to a job in one press. If any part is short, nothing is added.
- **Reorder list:** tick low parts to make a purchase, then send the order on WhatsApp and press Receive stock when it arrives.
- **Booking calendar:** a month of bookings. When a day reaches the daily limit, the website stops taking bookings for it and staff are asked first.
- **Customer page:** press a customer’s name to see their vehicles, jobs, invoices, payments and balance.

## Customer portal
Staff press **Portal code** on a customer and send the code (it works once, within 24 hours). Customers can approve estimates and see photos and invoices.

## Backups
- A copy is saved every day while the server runs. The last 30 are kept in `backups/`, with job photos in `backups/uploads`. Keep a copy on another device too.
- To restore: stop the server, move `blackgold.db` aside, copy the chosen backup here and rename it `blackgold.db`. Copy `backups/uploads` into `uploads` if photos were lost. Start again.

## Not automatic yet
WhatsApp and SMS buttons open a ready-written message that a person sends. The UPI QR code does not confirm payments; staff record them. Automatic versions need a WhatsApp Business API account, an SMS provider and a payment gateway.

## Before putting it on the internet
Use HTTPS, change all first passwords, and set `TRUST_PROXY=1` if it runs behind a reverse proxy. Never expose `blackgold.db`, `uploads` or `backups`.

## Files
- `server.js` routes and permissions, `billing.js` GST, invoices, stock and reports, `db.js` tables and backups.
- `public/app.js` staff screens, `public/print.js` printed pages, `public/portal.js` customer portal, `public/website.*` public website.
- Environment: `PORT` (default 3000), `DATA_DIR` (where the database, photos and backups live; default is the folder you start it from).

## Website media
Stock, not this workshop. Videos: Mixkit Free License, items 65, 4716, 41929, 41934, 41937. Photos: Pexels License, photos 8986070, 30470930, 4116169, 4022545, 6873020. Replace any file in `public/media`, keeping its name.
