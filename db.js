// Database: tables, upgrades of older databases, and small shared helpers.
const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || process.cwd();
const UPLOADS = path.join(DATA_DIR, 'uploads');
const BACKUPS = path.join(DATA_DIR, 'backups');
for (const dir of [UPLOADS, BACKUPS]) fs.mkdirSync(dir, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'blackgold.db'));
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS customers(id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, email TEXT, address TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS vehicles(id INTEGER PRIMARY KEY, customer_id INTEGER, registration TEXT NOT NULL, make_model TEXT, fuel TEXT, odometer INTEGER DEFAULT 0, vin TEXT, FOREIGN KEY(customer_id) REFERENCES customers(id));
CREATE TABLE IF NOT EXISTS services(id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT, price REAL DEFAULT 0, duration TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS inventory(id INTEGER PRIMARY KEY, sku TEXT, name TEXT NOT NULL, category TEXT, unit TEXT DEFAULT 'Nos', stock REAL DEFAULT 0, min_stock REAL DEFAULT 0, cost REAL DEFAULT 0, sale_price REAL DEFAULT 0, supplier TEXT);
CREATE TABLE IF NOT EXISTS staff(id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT, phone TEXT, pay_type TEXT, rate REAL DEFAULT 0, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY, job_no TEXT UNIQUE, customer_id INTEGER, vehicle_id INTEGER, date TEXT, promised_date TEXT, odometer INTEGER, fuel_level TEXT, complaint TEXT, diagnosis TEXT, work_status TEXT DEFAULT 'Received', priority TEXT DEFAULT 'Normal', assigned_to TEXT, labour REAL DEFAULT 0, parts REAL DEFAULT 0, discount REAL DEFAULT 0, tax REAL DEFAULT 0, total REAL DEFAULT 0, paid REAL DEFAULT 0, notes TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS job_lines(id INTEGER PRIMARY KEY, job_id INTEGER, line_type TEXT, description TEXT, qty REAL DEFAULT 1, rate REAL DEFAULT 0, amount REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS invoices(id INTEGER PRIMARY KEY, invoice_no TEXT UNIQUE, job_id INTEGER, date TEXT, subtotal REAL, discount REAL, tax REAL, total REAL, paid REAL, payment_mode TEXT, status TEXT);
CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY, date TEXT, category TEXT, description TEXT, amount REAL, payment_mode TEXT);
CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY, job_id INTEGER, date TEXT, amount REAL, mode TEXT, reference TEXT);
CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY, name TEXT NOT NULL, contact_person TEXT, phone TEXT, email TEXT, address TEXT, gstin TEXT, opening_balance REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS purchases(id INTEGER PRIMARY KEY, purchase_no TEXT UNIQUE, supplier_id INTEGER, date TEXT, invoice_ref TEXT, subtotal REAL DEFAULT 0, tax REAL DEFAULT 0, total REAL DEFAULT 0, paid REAL DEFAULT 0, payment_mode TEXT, status TEXT DEFAULT 'Draft', notes TEXT);
CREATE TABLE IF NOT EXISTS purchase_lines(id INTEGER PRIMARY KEY, purchase_id INTEGER, inventory_id INTEGER, description TEXT, qty REAL DEFAULT 1, cost REAL DEFAULT 0, amount REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS stock_movements(id INTEGER PRIMARY KEY, inventory_id INTEGER, date TEXT, movement_type TEXT, qty REAL, unit_cost REAL DEFAULT 0, reference TEXT, notes TEXT);
CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY, booking_no TEXT UNIQUE, customer_name TEXT, phone TEXT, vehicle_number TEXT, vehicle_model TEXT, service_type TEXT, preferred_date TEXT, preferred_time TEXT, status TEXT DEFAULT 'Requested', notes TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS inspections(id INTEGER PRIMARY KEY, job_id INTEGER, item TEXT, condition TEXT, notes TEXT, photo_url TEXT);
CREATE TABLE IF NOT EXISTS warranties(id INTEGER PRIMARY KEY, job_id INTEGER, customer_id INTEGER, vehicle_id INTEGER, item TEXT, warranty_start TEXT, warranty_end TEXT, terms TEXT, status TEXT DEFAULT 'Active');
CREATE TABLE IF NOT EXISTS shifts(id INTEGER PRIMARY KEY, staff_id INTEGER, date TEXT, check_in TEXT, check_out TEXT, hours REAL DEFAULT 0, notes TEXT);
CREATE TABLE IF NOT EXISTS audit_logs(id INTEGER PRIMARY KEY, action TEXT, resource TEXT, record_id INTEGER, details TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, salt TEXT NOT NULL, full_name TEXT, role TEXT NOT NULL, active INTEGER DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS customer_otps(id INTEGER PRIMARY KEY, phone TEXT NOT NULL, otp_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, used INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS app_settings(key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS packages(id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS package_items(id INTEGER PRIMARY KEY, package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE, service_id INTEGER, inventory_id INTEGER, qty REAL NOT NULL, rate REAL);
CREATE TABLE IF NOT EXISTS counters(name TEXT PRIMARY KEY, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER, customer_id INTEGER, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS login_attempts(key TEXT PRIMARY KEY, fails INTEGER NOT NULL, last INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invoice_lines(id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id), line_type TEXT, description TEXT, hsn TEXT, qty REAL, rate REAL, amount REAL, discount REAL, taxable REAL, gst_rate REAL, cgst REAL, sgst REAL, igst REAL, unit_cost REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS approvals(id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL, decision TEXT NOT NULL, total REAL, by_name TEXT, method TEXT, note TEXT, lines TEXT, user_name TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS supplier_payments(id INTEGER PRIMARY KEY, supplier_id INTEGER, purchase_id INTEGER, date TEXT, amount REAL, mode TEXT, reference TEXT);
CREATE TABLE IF NOT EXISTS photos(id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL, stage TEXT NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL, caption TEXT, user_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS reminder_log(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, ref_id INTEGER NOT NULL, due TEXT, user_name TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS salary_payments(id INTEGER PRIMARY KEY, staff_id INTEGER NOT NULL, month TEXT NOT NULL, base REAL, commission REAL, bonus REAL, deductions REAL, net REAL, mode TEXT, date TEXT, notes TEXT, UNIQUE(staff_id, month));
`);

const has = (table, col) => db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(col);
const columns = {
  customers: ['gstin TEXT', 'notes TEXT'],
  vehicles: ['insurance_expiry TEXT', 'puc_expiry TEXT', 'next_service_date TEXT', 'next_service_km INTEGER'],
  services: ['gst_rate REAL DEFAULT 18', 'hsn TEXT'],
  inventory: ['gst_rate REAL DEFAULT 18', 'hsn TEXT', 'active INTEGER DEFAULT 1'],
  staff: ['commission_rate REAL DEFAULT 0'],
  jobs: ["approval_status TEXT DEFAULT 'Not sent'", 'approved_total REAL', 'delivered_at TEXT', "kind TEXT DEFAULT 'Job'", 'buyer_name TEXT'],
  job_lines: ['inventory_id INTEGER', 'service_id INTEGER', 'unit_cost REAL DEFAULT 0', 'gst_rate REAL DEFAULT 18', 'hsn TEXT', 'user_id INTEGER'],
  invoices: ['taxable REAL DEFAULT 0', 'cgst REAL DEFAULT 0', 'sgst REAL DEFAULT 0', 'igst REAL DEFAULT 0', 'round_off REAL DEFAULT 0', "scheme TEXT DEFAULT 'none'", 'place_of_supply TEXT', 'snapshot TEXT', 'credit_note_no TEXT', 'cancelled_date TEXT', 'cancel_reason TEXT'],
  expenses: ['salary_id INTEGER'],
  payments: ["kind TEXT DEFAULT 'Payment'", 'voided INTEGER DEFAULT 0', 'void_reason TEXT', 'user_name TEXT'],
  purchases: ['received_at TEXT'],
  purchase_lines: ['gst_rate REAL DEFAULT 0', 'tax REAL DEFAULT 0'],
  bookings: ['job_id INTEGER'],
  audit_logs: ['user_name TEXT', 'role TEXT'],
  users: ['staff_id INTEGER', 'must_change INTEGER DEFAULT 0'],
  customer_otps: ['customer_id INTEGER']
};

const hashPassword = (password, salt) => crypto.scryptSync(String(password), salt, 64).toString('hex');
// First passwords are never kept in the code. They come from starter-passwords.json, which stays on this computer
// and is made with random passwords the first time it is needed.
const STARTER_FILE = path.join(__dirname, 'starter-passwords.json');
if (!fs.existsSync(STARTER_FILE)) {
  fs.writeFileSync(STARTER_FILE, JSON.stringify(Object.fromEntries(['owner', 'manager', 'accountant', 'mechanic'].map(u => [u, 'BG-' + crypto.randomBytes(9).toString('base64url')])), null, 2) + '\n');
  console.log('First sign-in passwords are in starter-passwords.json');
}
const first = JSON.parse(fs.readFileSync(STARTER_FILE, 'utf8'));
const starters = [['owner', 'Black Gold Owner'], ['manager', 'Workshop Manager'], ['accountant', 'Garage Accountant'], ['mechanic', 'Workshop Mechanic']].map(([u, name]) => [u, first[u], name, u]);

db.transaction(() => {
  const isOld = !has('users', 'must_change');
  for (const [table, defs] of Object.entries(columns)) for (const def of defs) if (!has(table, def.split(' ')[0])) db.exec(`ALTER TABLE ${table} ADD COLUMN ${def}`);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_invoice ON invoices(job_id) WHERE cancelled_date IS NULL AND snapshot IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS credit_note_numbers ON invoices(credit_note_no) WHERE credit_note_no IS NOT NULL;
    CREATE INDEX IF NOT EXISTS job_lines_job ON job_lines(job_id);
    CREATE INDEX IF NOT EXISTS invoice_lines_invoice ON invoice_lines(invoice_id);
    CREATE INDEX IF NOT EXISTS payments_job ON payments(job_id);
    CREATE INDEX IF NOT EXISTS jobs_vehicle ON jobs(vehicle_id);
    CREATE INDEX IF NOT EXISTS jobs_customer ON jobs(customer_id);
    CREATE INDEX IF NOT EXISTS customers_phone ON customers(phone);
    CREATE INDEX IF NOT EXISTS vehicles_plate ON vehicles(upper(replace(replace(replace(registration,' ',''),'-',''),'.','')));
    CREATE INDEX IF NOT EXISTS inventory_name ON inventory(lower(name));
    CREATE INDEX IF NOT EXISTS inventory_sku ON inventory(lower(sku));
  `);
  if (isOld) {
    // Older versions could save a purchase as "Received" without adding stock. Those go back to Draft so they can be received properly.
    db.exec(`
      INSERT INTO supplier_payments(supplier_id,purchase_id,date,amount,mode) SELECT supplier_id,id,date,paid,payment_mode FROM purchases WHERE paid>0;
      UPDATE purchases SET received_at=date,status='Received' WHERE purchase_no IN (SELECT reference FROM stock_movements WHERE movement_type='Purchase receipt');
      UPDATE purchases SET status='Draft' WHERE received_at IS NULL AND status IN ('Received','Paid','Part paid');
    `);
    // Remind anyone still using a starter password to change it.
    for (const [username, password] of starters) {
      const u = db.prepare('SELECT * FROM users WHERE username=?').get(username);
      if (u && hashPassword(password, u.salt) === u.password_hash) db.prepare('UPDATE users SET must_change=1 WHERE id=?').run(u.id);
    }
  }
  if (!db.prepare('SELECT 1 FROM services').get()) {
    const add = db.prepare('INSERT INTO services(name,category,price,duration) VALUES(?,?,?,?)');
    [['General service', 'Mechanical', 1800, '3-4 hrs'], ['Engine oil change', 'Mechanical', 650, '30 mins'], ['Brake service', 'Mechanical', 1200, '2 hrs'], ['AC service', 'Mechanical', 1500, '2 hrs'], ['Clutch work', 'Mechanical', 3500, '1 day'], ['Wheel alignment', 'Mechanical', 800, '45 mins'], ['Full car wash', 'Washing', 500, '45 mins'], ['Foam wash', 'Washing', 350, '30 mins'], ['Interior deep cleaning', 'Washing', 1800, '3 hrs'], ['Bike wash', 'Washing', 150, '20 mins']].forEach(x => add.run(...x));
  }
  if (!db.prepare('SELECT 1 FROM users').get()) {
    const add = db.prepare('INSERT INTO users(username,password_hash,salt,full_name,role,must_change) VALUES(?,?,?,?,?,1)');
    for (const [username, password, name, role] of starters) { const salt = crypto.randomBytes(16).toString('hex'); add.run(username, hashPassword(password, salt), salt, name, role); }
  }
})();

const cache = new Map();
const sql = q => { let s = cache.get(q); if (!s) cache.set(q, s = db.prepare(q)); return s; };
const get = (q, ...p) => sql(q).get(...p);
const all = (q, ...p) => sql(q).all(...p);
const run = (q, ...p) => sql(q).run(...p);
const insert = (table, data) => { const k = Object.keys(data); return Number(run(`INSERT INTO ${table}(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`, ...Object.values(data)).lastInsertRowid); };
const update = (table, id, data) => { const k = Object.keys(data); if (k.length) run(`UPDATE ${table} SET ${k.map(c => c + '=?').join(',')} WHERE id=?`, ...Object.values(data), id); };
const nextNumber = name => get('INSERT INTO counters(name,n) VALUES(?,1) ON CONFLICT(name) DO UPDATE SET n=n+1 RETURNING n', name).n;

const pad = n => String(n).padStart(2, '0');
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clock = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const now = () => { const d = new Date(); return `${today(d)} ${clock(d)}`; };
const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const DAILY = /^blackgold-\d{4}-\d\d-\d\d\.db$/, ANY = /^blackgold-[\d-]+\.db$/;
const backups = () => fs.readdirSync(BACKUPS).filter(f => ANY.test(f)).map(name => { const s = fs.statSync(path.join(BACKUPS, name)); return { name, size: s.size, at: `${today(s.mtime)} ${clock(s.mtime)}`, time: s.mtimeMs }; }).sort((a, b) => b.time - a.time);
async function backup(manual) {
  const d = new Date(), name = `blackgold-${today(d)}${manual ? '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) : ''}.db`;
  const tmp = path.join(BACKUPS, name + '.part');
  await db.backup(tmp);
  fs.renameSync(tmp, path.join(BACKUPS, name));
  const photos = path.join(BACKUPS, 'uploads');
  fs.mkdirSync(photos, { recursive: true });
  for (const f of fs.readdirSync(UPLOADS)) if (!fs.existsSync(path.join(photos, f))) fs.copyFileSync(path.join(UPLOADS, f), path.join(photos, f));
  for (const old of backups().filter(b => DAILY.test(b.name)).slice(30)) fs.unlinkSync(path.join(BACKUPS, old.name));
  for (const old of backups().filter(b => !DAILY.test(b.name)).slice(30)) fs.unlinkSync(path.join(BACKUPS, old.name));
  return name;
}
function startDailyBackup() {
  const check = () => { if (!fs.existsSync(path.join(BACKUPS, `blackgold-${today()}.db`))) backup().catch(e => console.error('Backup failed:', e.message)); };
  check();
  setInterval(check, 30 * 60 * 1000).unref();
}

module.exports = { db, get, all, run, insert, update, nextNumber, hashPassword, today, clock, now, round2, UPLOADS, BACKUPS, backup, backups, startDailyBackup };
