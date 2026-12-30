// Black Gold Mechanic Works: web server and API. Data lives in db.js, money rules in billing.js.
const express = require('express');
const QRCode = require('qrcode');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { db, get, all, run, insert, update, nextNumber, hashPassword, today, clock, now, round2, UPLOADS, BACKUPS, backup, backups, startDailyBackup } = require('./db');
const { Problem, confirmFirst, STATES, SETTING_KEYS, validGstin, settings, calculate, jobLines, activeInvoice, placeOfSupply, syncJob, moveStock, businessDetails, createInvoice, cancelInvoice, report, salarySheet } = require('./billing');

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
app.use('/api/import', express.json({ limit: '5mb' }));
app.use(express.json({ limit: '200kb' }));
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'" });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
// Website contact details come from Settings. Until those are filled in, public/site-config.js is used.
app.get('/site-config.js', (req, res, next) => {
  const s = settings(), site = { phone: s.site_phone, whatsapp: s.site_whatsapp, address: s.site_address, hours: s.site_hours, mapUrl: s.site_map };
  if (!Object.values(site).some(Boolean)) return next();
  res.type('js').set('Cache-Control', 'no-cache').send(`window.SITE = ${JSON.stringify(site)};`);
});
app.use(express.static(path.join(__dirname, 'public')));

/* ---------- helpers ---------- */
const handle = fn => (req, res, next) => { Promise.resolve().then(() => fn(req, res)).then(out => { if (!res.headersSent) res.json(out ?? { success: true }); }).catch(next); };
const inOneGo = fn => handle((req, res) => db.transaction(() => fn(req, res))());
const found = (row, what) => { if (!row) throw new Problem(`${what} not found`, 404); return row; };
const digits = v => String(v ?? '').replace(/\D/g, '');
const phone10 = v => { const d = digits(v); return d.length > 10 && /^(91|0)\d{10}$/.test(d) ? d.slice(-10) : d; };
const plate = v => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isDate = v => /^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(new Date(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().startsWith(v);
const isTime = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque'];

function readValue(type, raw, label) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (type === 'number' || type === 'signed' || type === 'whole') {
    const n = Number(raw);
    if (!Number.isFinite(n) || Math.abs(n) > 1e9) throw new Problem(`${label}: enter a number`);
    if (type !== 'signed' && n < 0) throw new Problem(`${label}: can’t be negative`);
    return type === 'whole' ? Math.round(n) : n;
  }
  if (type === 'flag') return raw === true || raw === 1 || raw === '1' || raw === 'on' ? 1 : 0;
  const text = String(raw).trim().slice(0, 2000);
  if (!text) return null;
  if (type === 'date' && !isDate(text)) throw new Problem(`${label}: enter a valid date`);
  if (type === 'time' && !isTime(text)) throw new Problem(`${label}: enter a time like 09:30`);
  if (Array.isArray(type) && !type.includes(text)) throw new Problem(`${label}: choose one of the options`);
  if (type.ref) { const id = Number(text); if (!Number.isInteger(id) || !get(`SELECT 1 FROM ${type.ref} WHERE id=?`, id)) throw new Problem(`${label}: choose from the list`); return id; }
  if (type === 'phone') return phone10(text) || null;
  if (type === 'gstin') { const g = text.toUpperCase().replace(/\s/g, ''); if (!validGstin(g)) throw new Problem(`${label}: that isn’t a valid GSTIN. Check it for typing mistakes`); return g; }
  return text;
}
// Reads only the listed fields from a request. A label ending in * is required.
function readFields(fields, body, partial) {
  const out = {};
  for (const [key, [label, type = 'text']] of Object.entries(fields)) {
    if (partial && !(key in body)) continue;
    const name = label.replace('*', ''), value = readValue(type, body[key], name);
    if (label.endsWith('*') && value === null) throw new Problem(`${name} is required`);
    if (value !== null || partial) out[key] = value;
  }
  return out;
}

/* ---------- sign-in, sessions, roles ---------- */
const sha = v => crypto.createHash('sha256').update(v).digest('hex');
const LOCK = 15 * 60 * 1000;
function checkLock(key, limit) {
  const a = get('SELECT * FROM login_attempts WHERE key=?', key);
  if (a && a.last < Date.now() - LOCK) run('DELETE FROM login_attempts WHERE key=?', key);
  else if (a && a.fails >= limit) throw new Problem(`Too many tries. Wait ${Math.ceil((a.last + LOCK - Date.now()) / 60000)} minutes and try again.`, 429);
}
const countTry = key => run('INSERT INTO login_attempts(key,fails,last) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET fails=fails+1,last=excluded.last', key, Date.now());
const clearTries = key => run('DELETE FROM login_attempts WHERE key=?', key);
function startSession(ids, hours) {
  const token = crypto.randomBytes(32).toString('hex');
  run('DELETE FROM sessions WHERE expires<?', Date.now());
  insert('sessions', { token_hash: sha(token), expires: Date.now() + hours * 3600 * 1000, ...ids });
  return token;
}
const bearer = req => (req.headers.authorization || '').replace(/^Bearer /, '');
const publicUser = u => ({ id: u.id, username: u.username, name: u.full_name, role: u.role, staff_id: u.staff_id, must_change: !!u.must_change });
const passwordMatches = (password, u) => crypto.timingSafeEqual(Buffer.from(hashPassword(password || '', u.salt), 'hex'), Buffer.from(u.password_hash, 'hex'));
const log = (user, action, resource, id, details) => insert('audit_logs', { action, resource, record_id: id ?? null, details: details || '', user_name: user?.full_name || user?.username || 'Unknown', role: user?.role || '', created_at: now() });

function auth(req, res, next) {
  const s = get('SELECT * FROM sessions WHERE token_hash=? AND expires>?', sha(bearer(req)), Date.now());
  const user = s?.user_id ? get('SELECT * FROM users WHERE id=? AND active=1', s.user_id) : s?.customer_id ? get("SELECT *, 'customer' role FROM customers WHERE id=?", s.customer_id) : null;
  if (!user) return res.status(401).json({ error: 'Please sign in' });
  req.user = user;
  next();
}
const role = (...roles) => (req, res, next) => roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Your role does not have permission for this' });
const owner = role('owner'), managers = role('owner', 'manager'), office = role('owner', 'manager', 'accountant');
const isMechanic = req => req.user.role === 'mechanic';

app.post('/api/auth/login', handle(req => {
  const username = String(req.body?.username || '').trim().toLowerCase(), key = `u:${username}|${req.ip}`, ipKey = `ip:${req.ip}`;
  checkLock(key, 5); checkLock(ipKey, 30);
  const u = get('SELECT * FROM users WHERE lower(username)=? AND active=1', username);
  if (!u || !passwordMatches(req.body?.password, u)) {
    countTry(key); countTry(ipKey);
    log({ username: username.slice(0, 60) }, 'Failed sign-in', 'sign-in', null, '');
    throw new Problem('Wrong username or password', 401);
  }
  clearTries(key);
  log(u, 'Signed in', 'sign-in', null, '');
  return { token: startSession({ user_id: u.id }, 12), user: publicUser(u) };
}));

/* ---------- customer portal ---------- */
app.post('/api/portal/sign-in', handle(req => {
  const phone = phone10(req.body?.phone), key = `p:${phone}`, ipKey = `ip:${req.ip}`;
  if (phone.length !== 10) throw new Problem('Enter your 10-digit mobile number');
  checkLock(key, 5); checkLock(ipKey, 30);
  const row = all('SELECT * FROM customer_otps WHERE phone=? AND used=0 AND customer_id IS NOT NULL AND expires_at>?', phone, Date.now()).find(r => { const [salt, hash] = r.otp_hash.split(':'); return sha(digits(req.body?.code) + salt) === hash; });
  if (!row) { countTry(key); countTry(ipKey); throw new Problem('That mobile number and code don’t match. Ask the workshop for a new code.', 401); }
  clearTries(key);
  run('UPDATE customer_otps SET used=1 WHERE id=?', row.id);
  return { token: startSession({ customer_id: row.customer_id }, 24 * 30) };
}));
const portal = [auth, role('customer')];
const ownJob = req => found(get('SELECT * FROM jobs WHERE id=? AND customer_id=?', req.params.id, req.user.id), 'Job');
app.get('/api/portal/summary', portal, handle(req => ({
  name: req.user.name,
  vehicles: all('SELECT id,registration,make_model,insurance_expiry,puc_expiry,next_service_date,next_service_km FROM vehicles WHERE customer_id=?', req.user.id),
  jobs: all("SELECT j.id,j.job_no,j.date,j.promised_date,j.complaint,j.diagnosis,j.work_status,j.approval_status,j.approved_total,j.total,j.discount,j.tax,j.paid,v.registration,v.make_model FROM jobs j LEFT JOIN vehicles v ON v.id=j.vehicle_id WHERE j.kind='Job' AND j.customer_id=? ORDER BY j.id DESC", req.user.id).map(j => {
    const shared = j.approval_status !== 'Not sent' || !!activeInvoice(j.id);
    return { ...j, ...(shared ? {} : { total: null, tax: null, discount: null }), lines: shared ? all('SELECT line_type,description,qty,rate,amount FROM job_lines WHERE job_id=? ORDER BY id', j.id) : [], photos: all('SELECT id,stage,caption FROM photos WHERE job_id=? ORDER BY id', j.id) };
  }),
  invoices: all('SELECT i.id,i.invoice_no,i.date,i.total,i.paid,i.status,j.job_no FROM invoices i JOIN jobs j ON j.id=i.job_id WHERE j.customer_id=? ORDER BY i.id DESC', req.user.id)
})));
app.post('/api/portal/jobs/:id/decision', portal, inOneGo(req => {
  const job = ownJob(req);
  if (!['Sent', 'Re-approval needed'].includes(job.approval_status)) throw new Problem('This estimate isn’t waiting for an answer');
  if (Number(req.body?.total) !== job.total) throw new Problem('The estimate has just changed. Check the new amount and answer again.', 409);
  recordDecision(job, { decision: req.body?.decision, by_name: req.user.name, method: 'Customer portal', note: String(req.body?.note || '').slice(0, 500) }, req.user.name);
  log({ full_name: req.user.name, role: 'customer' }, `${req.body.decision} estimate`, 'jobs', job.id, `${job.job_no}: ₹${job.total}`);
}));
app.get('/api/portal/documents/:type/:id', portal, handle(req => documentFor(req.params.type, req.params.id, req.user.id)));
app.get('/api/portal/photos/:id', portal, (req, res, next) => { const p = get('SELECT p.* FROM photos p JOIN jobs j ON j.id=p.job_id WHERE p.id=? AND j.customer_id=?', req.params.id, req.user.id); sendPhoto(p, res, next); });

/* ---------- public website ---------- */
app.get('/api/public/services', handle(() => all('SELECT id,name,category,price,duration FROM services WHERE active=1 ORDER BY id')));
const bookingFields = { customer_name: ['Name*'], phone: ['Mobile number*', 'phone'], vehicle_number: ['Vehicle number'], vehicle_model: ['Vehicle model'], service_type: ['Service'], preferred_date: ['Preferred date', 'date'], preferred_time: ['Preferred time'], notes: ['Notes'] };
const newBooking = data => { if (data.phone?.length !== 10) throw new Problem('Enter a 10-digit mobile number'); const booking_no = 'BG-BK-' + String(nextNumber('booking')).padStart(4, '0'); insert('bookings', { ...data, booking_no }); return { booking_no }; };
// The daily limit in Settings counts every booking for that date except cancelled ones.
const bookedOn = (date, exceptId) => get("SELECT COUNT(*) n FROM bookings WHERE preferred_date=? AND status<>'Cancelled' AND id<>?", date, exceptId || 0).n;
const dayIsFull = (date, exceptId) => { const limit = Number(settings().bookings_per_day) || 0; return !!date && limit > 0 && bookedOn(date, exceptId) >= limit; };
const recentBookings = new Map();
app.post('/api/bookings', (req, res, next) => {
  if (req.headers.authorization) return next(); // signed-in staff use the route further down
  handle(() => {
    const data = readFields(bookingFields, req.body || {}), hourAgo = Date.now() - 3600 * 1000, times = (recentBookings.get(req.ip) || []).filter(t => t > hourAgo);
    if (times.length >= 20) throw new Problem('Too many booking requests from this connection. Please call us instead.', 429);
    if (data.preferred_date && data.preferred_date < today()) throw new Problem('Choose today or a later date');
    if (dayIsFull(data.preferred_date)) throw new Problem('That day is full. Please choose another date.');
    const out = db.transaction(newBooking)(data);
    recentBookings.set(req.ip, [...times, Date.now()]);
    return out;
  })(req, res, next);
});

/* ---------- everything below is for signed-in staff ---------- */
app.use('/api', auth, (req, res, next) => req.user.role === 'customer' ? res.status(403).json({ error: 'Use the customer portal' }) : next());

// Activity log: every successful change is recorded with who did it. Passwords are never stored.
const VERBS = { POST: 'Added', PUT: 'Changed', DELETE: 'Deleted' };
app.use('/api', (req, res, next) => {
  if (!VERBS[req.method]) return next();
  const [resource, id, sub] = req.path.slice(1).split('/'), body = Buffer.isBuffer(req.body) ? {} : { ...(req.body || {}) };
  for (const k of Object.keys(body)) if (/password|code$/i.test(k)) body[k] = '(hidden)';
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
      if (res.locals.quiet) return;
    if (res.locals.detail) for (const k of Object.keys(body)) delete body[k];
    const text = res.locals.detail || Object.entries(body).filter(([, v]) => v !== null && v !== '').map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ').slice(0, 600);
    try { log(req.user, VERBS[req.method] + (sub ? ` (${sub.replace(/-/g, ' ')})` : ''), resource, Number(id) || res.locals.id || null, text); } catch (e) { console.error('Activity log:', e.message); }
  });
  next();
});

app.get('/api/auth/me', handle(req => publicUser(req.user)));
app.post('/api/auth/logout', handle(req => { run('DELETE FROM sessions WHERE token_hash=?', sha(bearer(req))); }));
const setPassword = (id, password, mustChange) => {
  if (String(password || '').length < 10) throw new Problem('Use at least 10 characters for the password');
  const salt = crypto.randomBytes(16).toString('hex');
  update('users', id, { salt, password_hash: hashPassword(password, salt), must_change: mustChange });
};
app.post('/api/auth/change-password', inOneGo(req => {
  const { currentPassword, newPassword } = req.body || {};
  if (!passwordMatches(currentPassword, req.user)) throw new Problem('Your current password is wrong');
  if (currentPassword === newPassword) throw new Problem('Choose a different password');
  setPassword(req.user.id, newPassword, 0);
  run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', req.user.id, sha(bearer(req)));
}));

const ROLES = ['owner', 'manager', 'accountant', 'mechanic'];
const keepAnOwner = () => { if (!get("SELECT 1 FROM users WHERE role='owner' AND active=1")) throw new Problem('There must be at least one active owner'); };
app.get('/api/users', owner, handle(() => all('SELECT u.id,u.username,u.full_name,u.role,u.active,u.staff_id,u.must_change,s.name staff_name FROM users u LEFT JOIN staff s ON s.id=u.staff_id ORDER BY u.id')));
app.post('/api/users', owner, inOneGo(req => {
  const data = readFields({ username: ['Username*'], full_name: ['Name*'], role: ['Role*', ROLES], staff_id: ['Staff record', { ref: 'staff' }] }, req.body);
  data.username = data.username.toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(data.username)) throw new Problem('Username: use 3 or more letters, numbers, dots or dashes');
  if (get('SELECT 1 FROM users WHERE lower(username)=?', data.username)) throw new Problem('That username is already used');
  const id = insert('users', { ...data, password_hash: '', salt: '' });
  setPassword(id, req.body.password, 1);
  return { id };
}));
app.put('/api/users/:id', owner, inOneGo(req => {
  const u = found(get('SELECT * FROM users WHERE id=?', req.params.id), 'Login');
  const data = readFields({ full_name: ['Name*'], role: ['Role*', ROLES], staff_id: ['Staff record', { ref: 'staff' }], active: ['Active', 'flag'] }, req.body, true);
  update('users', u.id, data);
  keepAnOwner();
  if (data.active === 0) run('DELETE FROM sessions WHERE user_id=?', u.id);
}));
app.post('/api/users/:id/reset-password', owner, inOneGo(req => {
  const u = found(get('SELECT * FROM users WHERE id=?', req.params.id), 'Login');
  setPassword(u.id, req.body.password, u.id === req.user.id ? 0 : 1);
  run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', u.id, sha(bearer(req)));
  run('DELETE FROM login_attempts WHERE key LIKE ?', `u:${u.username.toLowerCase()}|%`);
}));
app.get('/api/activity', owner, handle(() => all('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 500')));

/* ---------- settings and backups ---------- */
app.get('/api/settings', office, handle(() => ({ ...settings(), states: STATES })));
app.get('/api/calendar', office, handle(req => {
  const month = readMonth(req.query.month);
  return { limit: Number(settings().bookings_per_day) || 0, bookings: all("SELECT b.*, j.job_no FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id WHERE b.preferred_date LIKE ? AND b.status<>'Cancelled' ORDER BY b.preferred_date, b.preferred_time, b.id", month + '-%'), undated: all("SELECT * FROM bookings WHERE preferred_date IS NULL AND status NOT IN ('Cancelled','Converted') ORDER BY id") };
}));
app.put('/api/settings', owner, inOneGo(req => {
  const fields = Object.fromEntries(SETTING_KEYS.map(k => [k, [k.replace(/_/g, ' ')]]));
  Object.assign(fields, { gstin: ['GSTIN', 'gstin'], gst_scheme: ['GST type', ['regular', 'composition']], invoice_prefix: ['Invoice prefix'] });
  const data = readFields(fields, req.body, true);
  if (data.invoice_prefix && !/^[A-Z0-9-]{1,5}$/i.test(data.invoice_prefix)) throw new Problem('Invoice prefix: use up to 5 letters or numbers');
  if (data.upi_id && !/^[\w.-]{2,}@[a-z0-9.-]{2,}$/i.test(data.upi_id)) throw new Problem('UPI ID: it should look like name@bank');
  if (data.website_url && !/^https?:\/\//.test(data.website_url)) throw new Problem('Website address: start with https://');
  if (data.site_map && !/^https:\/\//.test(data.site_map)) throw new Problem('Google Maps link: start with https://');
  if (data.site_whatsapp) { const w = phone10(data.site_whatsapp); if (w.length < 10 || w.length > 13) throw new Problem('Website WhatsApp: enter a 10-digit mobile number'); data.site_whatsapp = w.length === 10 ? '91' + w : w; }
  if ('bookings_per_day' in data) { const n = Number(data.bookings_per_day || 0); if (!Number.isInteger(n) || n < 0 || n > 500) throw new Problem('Bookings per day: enter a whole number'); data.bookings_per_day = n ? String(n) : null; }
  for (const [k, v] of Object.entries(data)) run('INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, v || '');
  for (const j of all("SELECT id FROM jobs WHERE work_status NOT IN ('Delivered','Cancelled')")) syncJob(j.id);
}));
app.get('/api/backups', owner, handle(() => backups().map(({ time, ...b }) => b)));
app.post('/api/backups', owner, handle(async () => ({ name: await backup(true) })));
app.get('/api/backups/:name', owner, (req, res, next) => backups().some(b => b.name === req.params.name) ? res.download(path.join(BACKUPS, req.params.name)) : next(new Problem('Backup not found', 404)));

/* ---------- customers, vehicles and other simple records ---------- */
const STAFF = ['owner', 'manager', 'accountant', 'mechanic'], OFFICE = ['owner', 'manager', 'accountant'], MANAGERS = ['owner', 'manager'];
const resources = {
  customers: { read: OFFICE, write: MANAGERS, usedBy: { vehicles: 'customer_id', jobs: 'customer_id', warranties: 'customer_id' },
    list: "SELECT c.*, (SELECT COUNT(*) FROM vehicles v WHERE v.customer_id=c.id) vehicles, (SELECT COALESCE(ROUND(SUM(i.total-i.paid),2),0) FROM invoices i JOIN jobs j ON j.id=i.job_id WHERE j.customer_id=c.id AND i.cancelled_date IS NULL) owes FROM customers c ORDER BY c.id DESC",
    fields: { name: ['Name*'], phone: ['Mobile number', 'phone'], email: ['Email'], address: ['Address'], gstin: ['Customer GSTIN', 'gstin'], notes: ['Notes'] },
    check(d, body, id) {
      const twin = d.phone && get('SELECT name FROM customers WHERE phone=? AND id<>?', d.phone, id || 0);
      if (twin && !body.override) throw confirmFirst(`${twin.name} already has this mobile number. Save anyway?`);
    } },
  vehicles: { read: STAFF, write: MANAGERS, usedBy: { jobs: 'vehicle_id', warranties: 'vehicle_id' },
    list: 'SELECT v.*, c.name customer_name, c.phone FROM vehicles v LEFT JOIN customers c ON c.id=v.customer_id ORDER BY v.id DESC',
    fields: { customer_id: ['Customer*', { ref: 'customers' }], registration: ['Registration number*'], make_model: ['Make and model'], fuel: ['Fuel', ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid']], odometer: ['Odometer', 'whole'], vin: ['Chassis number'], insurance_expiry: ['Insurance expiry', 'date'], puc_expiry: ['PUC expiry', 'date'], next_service_date: ['Next service date', 'date'], next_service_km: ['Next service km', 'whole'] },
    check(d, body, id) {
      if (!d.registration) return;
      d.registration = d.registration.toUpperCase();
      const twin = findVehicle(d.registration);
      if (twin && twin.id !== Number(id)) throw new Problem(`${twin.registration} is already registered`);
    } },
  services: { read: STAFF, write: MANAGERS, usedBy: { job_lines: 'service_id', package_items: 'service_id' }, list: 'SELECT * FROM services ORDER BY active DESC, id',
    fields: { name: ['Name*'], category: ['Category'], price: ['Price', 'number'], gst_rate: ['GST rate', 'number'], hsn: ['SAC code'], duration: ['Time needed'], active: ['Active', 'flag'] } },
  inventory: { read: OFFICE, write: MANAGERS, usedBy: { job_lines: 'inventory_id', purchase_lines: 'inventory_id', package_items: 'inventory_id' }, list: 'SELECT * FROM inventory ORDER BY active DESC, name',
    fields: { sku: ['Part code'], name: ['Name*'], category: ['Category'], unit: ['Unit'], min_stock: ['Low stock level', 'number'], cost: ['Cost', 'number'], sale_price: ['Selling price', 'number'], gst_rate: ['GST rate', 'number'], hsn: ['HSN code'], supplier: ['Supplier'], active: ['Active', 'flag'] },
    created(id, body) { const qty = readValue('number', body.stock, 'Opening stock'); if (qty) moveStock(id, qty, 'Opening stock'); },
    canDelete(id) { if (get("SELECT 1 FROM stock_movements WHERE inventory_id=? AND movement_type<>'Opening stock'", id)) throw new Problem('This part has stock history. Edit it and switch it off instead.'); run('DELETE FROM stock_movements WHERE inventory_id=?', id); } },
  staff: { read: OFFICE, write: MANAGERS, usedBy: { shifts: 'staff_id', salary_payments: 'staff_id', users: 'staff_id', jobs: 'assigned_to' }, list: 'SELECT * FROM staff ORDER BY active DESC, name',
    fields: { name: ['Name*'], role: ['Role'], phone: ['Mobile number', 'phone'], pay_type: ['Pay type', ['Monthly', 'Daily', 'Per job']], rate: ['Pay', 'number'], commission_rate: ['Commission %', 'number'], active: ['Active', 'flag'] },
    check(d) { if (d.commission_rate > 100) throw new Problem('Commission can’t be more than 100%'); } },
  suppliers: { read: OFFICE, write: OFFICE, usedBy: { purchases: 'supplier_id', supplier_payments: 'supplier_id' },
    list: 'SELECT s.*, ROUND(COALESCE(s.opening_balance,0)+(SELECT COALESCE(SUM(total),0) FROM purchases p WHERE p.supplier_id=s.id AND p.received_at IS NOT NULL)-(SELECT COALESCE(SUM(amount),0) FROM supplier_payments x WHERE x.supplier_id=s.id),2) balance FROM suppliers s ORDER BY s.name',
    fields: { name: ['Name*'], contact_person: ['Contact person'], phone: ['Phone'], email: ['Email'], address: ['Address'], gstin: ['GSTIN', 'gstin'], opening_balance: ['Opening balance', 'number'] } },
  expenses: { read: OFFICE, write: OFFICE, list: 'SELECT * FROM expenses ORDER BY date DESC, id DESC',
    fields: { date: ['Date*', 'date'], category: ['Category*'], description: ['Description'], amount: ['Amount*', 'number'], payment_mode: ['Paid by', MODES] },
    check(d, body, id) { if (d.amount === 0) throw new Problem('Enter the amount'); if (id) this.canDelete(id); },
    canDelete(id) { if (get('SELECT salary_id FROM expenses WHERE id=?', id)?.salary_id) throw new Problem('This came from a salary payment. Undo it on the Salaries page.'); } },
  inspections: { read: STAFF, write: STAFF, list: 'SELECT i.*, j.job_no, j.assigned_to, v.registration FROM inspections i LEFT JOIN jobs j ON j.id=i.job_id LEFT JOIN vehicles v ON v.id=j.vehicle_id ORDER BY i.id DESC',
    fields: { job_id: ['Job*', { ref: 'jobs' }], item: ['Checked item*'], condition: ['Condition', ['Good', 'Monitor', 'Needs attention', 'Replace immediately']], notes: ['Notes'] },
    check(d, body, id, req) { if (d.job_id) visibleJob(req, d.job_id); if (id) visibleJob(req, get('SELECT job_id FROM inspections WHERE id=?', id)?.job_id); } },
  warranties: { read: OFFICE, write: MANAGERS, list: 'SELECT w.*, c.name customer_name, v.registration, j.job_no FROM warranties w LEFT JOIN customers c ON c.id=w.customer_id LEFT JOIN vehicles v ON v.id=w.vehicle_id LEFT JOIN jobs j ON j.id=w.job_id ORDER BY w.id DESC',
    fields: { job_id: ['Job*', { ref: 'jobs' }], item: ['Covered part or work*'], warranty_start: ['Start date', 'date'], warranty_end: ['End date', 'date'], terms: ['Terms'], status: ['Status', ['Active', 'Expired', 'Claimed', 'Void']] },
    check(d) { if (d.job_id) { const j = get('SELECT * FROM jobs WHERE id=?', d.job_id); d.customer_id = j.customer_id; d.vehicle_id = j.vehicle_id; } } },
  bookings: { read: OFFICE, write: MANAGERS, list: 'SELECT b.*, j.job_no FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id ORDER BY b.id DESC',
    fields: { ...bookingFields, status: ['Status', ['Requested', 'Confirmed', 'Arrived', 'Cancelled']] }, create: data => newBooking(data),
    check(d, body, id) { if (id && get('SELECT job_id FROM bookings WHERE id=?', id)?.job_id) throw new Problem('This booking already became a job. Edit the job instead.'); const moved = d.preferred_date && d.preferred_date !== (id && get('SELECT preferred_date FROM bookings WHERE id=?', id)?.preferred_date); if (moved && !body.override && dayIsFull(d.preferred_date, id)) throw confirmFirst(`That day already has ${bookedOn(d.preferred_date, id)} bookings, which is your daily limit. Add this one anyway?`); } }
};
const findVehicle = registration => plate(registration) ? get("SELECT * FROM vehicles WHERE upper(replace(replace(replace(registration,' ',''),'-',''),'.',''))=?", plate(registration)) : null;

for (const [table, r] of Object.entries(resources)) {
  const oneRow = req => found(get(`SELECT * FROM ${table} WHERE id=?`, req.params.id), 'Record');
  app.get(`/api/${table}`, role(...r.read), handle(req => {
    const rows = all(r.list);
    if (!isMechanic(req)) return rows;
    if (table === 'inspections') return rows.filter(x => !x.assigned_to || x.assigned_to === String(req.user.staff_id));
    return table === 'vehicles' ? rows.map(({ customer_name, phone, customer_id, ...v }) => v) : rows;
  }));
  app.post(`/api/${table}`, role(...r.write), inOneGo((req, res) => {
    const data = readFields(r.fields, req.body || {});
    r.check?.(data, req.body, null, req);
    if (r.create) return r.create(data);
    const id = res.locals.id = insert(table, data);
    r.created?.(id, req.body);
    return get(`SELECT * FROM ${table} WHERE id=?`, id);
  }));
  app.put(`/api/${table}/:id`, role(...r.write), inOneGo(req => {
    const row = oneRow(req), data = readFields(r.fields, req.body || {}, true);
    r.check?.(data, req.body, row.id, req);
    update(table, row.id, data);
    if (table === 'customers' && 'gstin' in data) for (const j of all("SELECT id FROM jobs WHERE customer_id=? AND work_status NOT IN ('Delivered','Cancelled')", row.id)) syncJob(j.id);
    return get(`SELECT * FROM ${table} WHERE id=?`, row.id);
  }));
  app.delete(`/api/${table}/:id`, owner, inOneGo(req => {
    const row = oneRow(req);
    r.canDelete?.(row.id);
    for (const [other, col] of Object.entries(r.usedBy || {})) {
      const n = get(`SELECT COUNT(*) n FROM ${other} WHERE ${col}=?`, col === 'assigned_to' ? String(row.id) : row.id).n;
      if (n) throw new Problem(`This can’t be deleted because ${n} ${other.replace(/_/g, ' ')} record${n > 1 ? 's use' : ' uses'} it.${'active' in row ? ' Edit it and switch it off instead.' : ''}`);
    }
    run(`DELETE FROM ${table} WHERE id=?`, row.id);
  }));
}

app.post('/api/inventory/:id/adjust', managers, inOneGo(req => {
  const item = found(get('SELECT * FROM inventory WHERE id=?', req.params.id), 'Part');
  const counted = readValue('number', req.body.counted, 'Counted stock'), reason = readValue('text', req.body.reason, 'Reason');
  if (counted === null || !reason) throw new Problem('Enter the counted stock and the reason');
  const change = Math.round((counted - item.stock) * 1000) / 1000;
  if (!change) throw new Problem('That is the same as the current stock');
  moveStock(item.id, change, 'Adjustment', { notes: reason });
}));
app.get('/api/stock_movements', office, handle(() => all('SELECT m.*, i.name item_name, i.unit FROM stock_movements m LEFT JOIN inventory i ON i.id=m.inventory_id ORDER BY m.id DESC')));

app.post('/api/customers/:id/portal-code', office, inOneGo(req => {
  const c = found(get('SELECT * FROM customers WHERE id=?', req.params.id), 'Customer');
  if (phone10(c.phone).length !== 10) throw new Problem('Add this customer’s 10-digit mobile number first');
  const code = String(crypto.randomInt(100000, 1000000)), salt = crypto.randomBytes(8).toString('hex');
  run('UPDATE customer_otps SET used=1 WHERE customer_id=?', c.id);
  insert('customer_otps', { phone: phone10(c.phone), customer_id: c.id, otp_hash: `${salt}:${sha(code + salt)}`, expires_at: Date.now() + 24 * 3600 * 1000 });
  clearTries(`p:${phone10(c.phone)}`);
  return { code, phone: c.phone, name: c.name };
}));

app.get('/api/vehicles/:id/history', handle(req => {
  const v = found(get('SELECT v.*, c.name customer_name, c.phone FROM vehicles v LEFT JOIN customers c ON c.id=v.customer_id WHERE v.id=?', req.params.id), 'Vehicle');
  const jobs = all('SELECT id,job_no,date,odometer,complaint,diagnosis,work_status,total,delivered_at FROM jobs WHERE vehicle_id=? ORDER BY id DESC', v.id).map(j => ({ ...j, lines: jobLines(j.id).map(l => ({ line_type: l.line_type, description: l.description, qty: l.qty })) }));
  const warranties = all('SELECT * FROM warranties WHERE vehicle_id=? ORDER BY id DESC', v.id);
  if (isMechanic(req)) { delete v.customer_name; delete v.phone; jobs.forEach(j => delete j.total); }
  return { vehicle: v, jobs, warranties };
}));

/* ---------- jobs ---------- */
const STATUSES = ['Received', 'Inspection', 'Estimate pending', 'Approval pending', 'In progress', 'Quality check', 'Ready for delivery', 'Delivered', 'Cancelled'];
const NEEDS_APPROVAL = ['In progress', 'Quality check', 'Ready for delivery', 'Delivered'];
const MONEY = ['labour', 'parts', 'discount', 'tax', 'total', 'paid', 'approved_total'];
const JOB_LIST = 'SELECT j.*, COALESCE(c.name, j.buyer_name) customer_name, c.phone, v.registration, v.make_model, s.name staff_name, (SELECT status FROM invoices i WHERE i.job_id=j.id AND i.cancelled_date IS NULL) invoice_status FROM jobs j LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN vehicles v ON v.id=j.vehicle_id LEFT JOIN staff s ON s.id=CAST(j.assigned_to AS INTEGER)';
const mine = (req, j) => !isMechanic(req) || !j.assigned_to || j.assigned_to === String(req.user.staff_id);
const hideMoney = (req, j) => { if (isMechanic(req)) for (const k of [...MONEY, 'customer_name', 'phone', 'invoice_status']) delete j[k]; return j; };
function visibleJob(req, id) { const j = found(get(`${JOB_LIST} WHERE j.id=?`, id), 'Job'); if (!mine(req, j) || (isMechanic(req) && j.kind === 'Counter')) throw new Problem('This job is assigned to someone else', 403); return j; }
const isLocked = job => activeInvoice(job.id) ? 'The invoice is already made, so the lines are locked. Cancel the invoice first.' : ['Delivered', 'Cancelled'].includes(job.work_status) ? `This job is ${job.work_status.toLowerCase()}, so the lines are locked. Change its status to edit them.` : '';
const mustBeOpen = job => { const why = isLocked(job); if (why) throw new Problem(why); };

// Reuses a known customer (by mobile number) and vehicle (by registration) instead of making copies.
function findOrCreate({ name, phone, registration, make_model }, override) {
  phone = phone10(phone);
  const known = findVehicle(registration), matches = phone ? all('SELECT * FROM customers WHERE phone=?', phone) : [];
  let customer = matches.find(c => c.id === known?.customer_id) || matches.find(c => c.name.toLowerCase() === String(name || '').trim().toLowerCase()) || matches[0];
  const current = known && get('SELECT * FROM customers WHERE id=?', known.customer_id);
  if (current && !phone && (!name || String(name).trim().toLowerCase() === current.name.toLowerCase())) customer = current;
  if (known && customer?.id !== known.customer_id) {
    if (current && !override) throw confirmFirst(`${known.registration} is registered to ${current.name} (${current.phone || 'no number'}). Move it to ${customer?.name || name}?`);
  }
  if (!customer) { if (!String(name || '').trim()) throw new Problem('Enter the customer’s name'); customer = { id: insert('customers', { name: String(name).trim().slice(0, 100), phone: phone || null }) }; }
  if (known) { if (known.customer_id !== customer.id) update('vehicles', known.id, { customer_id: customer.id }); return { customer_id: customer.id, vehicle_id: known.id }; }
  if (!plate(registration)) throw new Problem('Enter the vehicle’s registration number');
  return { customer_id: customer.id, vehicle_id: insert('vehicles', { customer_id: customer.id, registration: String(registration).trim().toUpperCase().slice(0, 20), make_model: make_model || '' }) };
}
const createJob = data => { const job_no = 'BG-JC-' + String(nextNumber('job')).padStart(4, '0'); return { id: insert('jobs', { date: today(), ...data, job_no }), job_no }; };

const jobFields = { date: ['Received date', 'date'], promised_date: ['Promised date', 'date'], odometer: ['Odometer', 'whole'], fuel_level: ['Fuel level', ['Empty', '1/4', '1/2', '3/4', 'Full']], complaint: ['Customer’s request*'], diagnosis: ['Diagnosis'], priority: ['Priority', ['Normal', 'High', 'Urgent']], assigned_to: ['Mechanic', { ref: 'staff' }], notes: ['Internal notes'] };
const jobData = (fields, body, partial) => { const d = readFields(fields, body, partial); if (d.assigned_to) d.assigned_to = String(d.assigned_to); return d; };
const raiseOdometer = (vehicleId, km) => { if (km) run('UPDATE vehicles SET odometer=? WHERE id=? AND COALESCE(odometer,0)<?', km, vehicleId, km); };

app.get('/api/jobs', handle(req => all(`${JOB_LIST} WHERE j.kind='Job' ORDER BY j.id DESC`).filter(j => mine(req, j)).map(j => hideMoney(req, j))));
app.post('/api/jobs', managers, inOneGo((req, res) => {
  const data = jobData(jobFields, req.body);
  if (req.body.vehicle_id) { const v = found(get('SELECT * FROM vehicles WHERE id=?', Number(req.body.vehicle_id)), 'Vehicle'); Object.assign(data, { vehicle_id: v.id, customer_id: v.customer_id }); }
  else Object.assign(data, findOrCreate({ name: req.body.customer_name, phone: req.body.phone, registration: req.body.registration, make_model: req.body.make_model }, req.body.override));
  const job = createJob(data);
  raiseOdometer(data.vehicle_id, data.odometer);
  res.locals.id = job.id;
  return job;
}));
app.get('/api/jobs/:id', handle(req => {
  const job = visibleJob(req, req.params.id), mechanic = isMechanic(req);
  const lines = jobLines(job.id).map(l => mechanic ? { id: l.id, line_type: l.line_type, description: l.description, qty: l.qty, mine: l.user_id === req.user.id } : l);
  return {
    job: hideMoney(req, job), lines, locked: isLocked(job),
    inspections: all('SELECT * FROM inspections WHERE job_id=? ORDER BY id', job.id),
    photos: all('SELECT id,stage,caption,user_id,created_at FROM photos WHERE job_id=? ORDER BY id', job.id),
    ...(mechanic ? {} : {
      approvals: all('SELECT id,decision,total,by_name,method,note,user_name,at FROM approvals WHERE job_id=? ORDER BY id DESC', job.id),
      payments: all('SELECT * FROM payments WHERE job_id=? ORDER BY id', job.id),
      invoices: all('SELECT id,invoice_no,date,total,paid,status,credit_note_no,cancel_reason FROM invoices WHERE job_id=? ORDER BY id DESC', job.id),
      place_of_supply: placeOfSupply(get('SELECT * FROM customers WHERE id=?', job.customer_id), settings())
    })
  };
}));
app.put('/api/jobs/:id', role('owner', 'manager', 'mechanic'), inOneGo(req => {
  const job = visibleJob(req, req.params.id);
  const { diagnosis, notes, odometer } = jobFields;
  const data = jobData(isMechanic(req) ? { diagnosis, notes, odometer } : { ...jobFields, discount: ['Discount', 'number'] }, req.body, true);
  if ('discount' in data) { mustBeOpen(job); data.discount = data.discount || 0; if (data.discount > round2(job.labour + job.parts)) throw new Problem('The discount is more than the job’s total'); }
  update('jobs', job.id, data);
  raiseOdometer(job.vehicle_id, data.odometer);
  if ('discount' in data) syncJob(job.id);
}));
app.delete('/api/jobs/:id', owner, inOneGo(req => {
  const job = visibleJob(req, req.params.id);
  for (const t of ['job_lines', 'invoices', 'payments', 'photos', 'inspections', 'warranties', 'approvals']) if (get(`SELECT 1 FROM ${t} WHERE job_id=?`, job.id)) throw new Problem('This job has work, photos or money recorded, so it can’t be deleted. Set it to Cancelled instead.');
  run("UPDATE bookings SET job_id=NULL, status='Confirmed' WHERE job_id=?", job.id);
  run('DELETE FROM jobs WHERE id=?', job.id);
}));
app.post('/api/jobs/:id/claim', role('mechanic'), inOneGo(req => {
  const job = visibleJob(req, req.params.id);
  if (!req.user.staff_id) throw new Problem('Your login isn’t linked to a staff record yet. Ask the owner to link it under Staff logins.');
  if (job.assigned_to) throw new Problem('This job is already yours');
  update('jobs', job.id, { assigned_to: String(req.user.staff_id) });
}));
app.post('/api/jobs/:id/status', role('owner', 'manager', 'mechanic'), inOneGo(req => {
  const job = visibleJob(req, req.params.id), next = req.body.status, sure = req.body.override && !isMechanic(req);
  if (job.kind === 'Counter') throw new Problem('A counter sale has no work status');
  if (!STATUSES.includes(next)) throw new Problem('Choose a status');
  if (next === job.work_status) return;
  if (isMechanic(req) && ['Delivered', 'Cancelled'].includes(next)) throw new Problem('Only the office can deliver or cancel a job', 403);
  if (['Delivered', 'Cancelled'].includes(job.work_status) && isMechanic(req)) throw new Problem('Only the office can reopen this job', 403);
  if (NEEDS_APPROVAL.includes(next) && job.approval_status !== 'Approved' && !sure) {
    if (isMechanic(req)) throw new Problem('The customer hasn’t approved the estimate yet. Ask the office first.');
    if (next !== 'Delivered') throw confirmFirst('The customer hasn’t approved this estimate. Start work anyway?');
  }
  if (next === 'Cancelled') {
    if (activeInvoice(job.id)) throw new Problem('Cancel the invoice first');
    if (get('SELECT 1 FROM job_lines WHERE job_id=? AND inventory_id IS NOT NULL', job.id)) throw new Problem('Remove the parts from the job first, so they go back into stock');
    if (job.paid > 0) throw new Problem('Refund the customer’s payment first');
  }
  const change = { work_status: next, delivered_at: null };
  if (next === 'Delivered') {
    const next_service = readFields({ next_service_date: ['Next service date', 'date'], next_service_km: ['Next service km', 'whole'] }, req.body, true);
    if (!sure) {
      const issues = [];
      if (job.approval_status !== 'Approved') issues.push('The customer has not approved the estimate.');
      if (!activeInvoice(job.id)) issues.push('There is no invoice yet.');
      if (round2(job.total - job.paid) > 0) issues.push(`₹${round2(job.total - job.paid)} is still unpaid.`);
      if (issues.length) throw confirmFirst(issues.join(' ') + ' Deliver the vehicle anyway?');
    }
    change.delivered_at = today();
    update('vehicles', job.vehicle_id, next_service);
  }
  update('jobs', job.id, change);
}));

const lineFields = { line_type: ['Type*', ['Labour', 'Service', 'Part', 'Other']], description: ['Description'], qty: ['Quantity*', 'number'], rate: ['Price', 'number'], gst_rate: ['GST rate', 'number'], hsn: ['HSN/SAC'], inventory_id: ['Part', { ref: 'inventory' }], service_id: ['Service', { ref: 'services' }] };
app.get('/api/parts', handle(req => all('SELECT id,name,sku,unit,stock,sale_price,gst_rate,hsn FROM inventory WHERE active=1 ORDER BY name').map(p => isMechanic(req) ? { id: p.id, name: p.name, sku: p.sku, unit: p.unit, stock: p.stock } : p)));
// Adds one line to a job or counter sale. Parts from stock are taken out at once.
function addLine(req, job, body) {
  const d = readFields(lineFields, body);
  if (!d.qty) throw new Problem('Quantity must be more than 0');
  if (isMechanic(req)) for (const k of ['rate', 'gst_rate', 'hsn']) delete d[k];
  const sac = settings().default_sac;
  if (d.inventory_id) {
    const p = get('SELECT * FROM inventory WHERE id=?', d.inventory_id);
    Object.assign(d, { line_type: 'Part', service_id: null, description: d.description || p.name, rate: d.rate ?? p.sale_price, gst_rate: d.gst_rate ?? p.gst_rate, hsn: d.hsn ?? p.hsn, unit_cost: p.cost || 0 });
    moveStock(p.id, -d.qty, 'Job consumption', { reference: job.job_no, notes: d.description });
  } else if (d.service_id) {
    const s = get('SELECT * FROM services WHERE id=?', d.service_id);
    Object.assign(d, { line_type: 'Service', description: d.description || s.name, rate: d.rate ?? s.price, gst_rate: d.gst_rate ?? s.gst_rate, hsn: d.hsn ?? s.hsn ?? sac });
  }
  if (!d.description) throw new Problem('Describe the work or part');
  if (d.line_type === 'Labour') d.hsn = d.hsn ?? sac;
  if (d.gst_rate > 40) throw new Problem('Check the GST rate');
  d.rate = d.rate || 0;
  insert('job_lines', { ...d, gst_rate: d.gst_rate ?? 18, job_id: job.id, amount: round2(d.qty * d.rate), user_id: req.user.id });
}
app.post('/api/jobs/:id/lines', role('owner', 'manager', 'mechanic'), inOneGo(req => { const job = visibleJob(req, req.params.id); mustBeOpen(job); addLine(req, job, req.body); syncJob(job.id); }));
app.put('/api/jobs/:id/lines/:line', managers, inOneGo(req => {
  const job = visibleJob(req, req.params.id), line = found(get('SELECT * FROM job_lines WHERE id=? AND job_id=?', req.params.line, job.id), 'Line');
  mustBeOpen(job);
  const { description, qty, rate, gst_rate, hsn } = lineFields, d = readFields({ description: ['Description*'], qty, rate, gst_rate, hsn }, req.body, true), next = { ...line, ...d };
  if (!next.qty) throw new Problem('Quantity must be more than 0');
  if (next.gst_rate > 40) throw new Problem('Check the GST rate');
  if (line.inventory_id && next.qty !== line.qty) moveStock(line.inventory_id, line.qty - next.qty, 'Job consumption', { cost: line.unit_cost, reference: job.job_no, notes: 'Quantity changed' });
  update('job_lines', line.id, { ...d, rate: next.rate || 0, amount: round2(next.qty * (next.rate || 0)) });
  syncJob(job.id);
}));
app.delete('/api/jobs/:id/lines/:line', role('owner', 'manager', 'mechanic'), inOneGo(req => {
  const job = visibleJob(req, req.params.id), line = found(get('SELECT * FROM job_lines WHERE id=? AND job_id=?', req.params.line, job.id), 'Line');
  mustBeOpen(job);
  if (isMechanic(req) && line.user_id !== req.user.id) throw new Problem('You can only remove lines you added', 403);
  if (line.inventory_id) moveStock(line.inventory_id, line.qty, 'Returned from job', { cost: line.unit_cost, reference: job.job_no, notes: line.description });
  run('DELETE FROM job_lines WHERE id=?', line.id);
  syncJob(job.id);
}));

/* estimates */
function recordDecision(job, d, userName) {
  if (!['Approved', 'Declined'].includes(d.decision)) throw new Problem('Choose approved or declined');
  if (!d.by_name) throw new Problem('Enter who gave the answer');
  insert('approvals', { job_id: job.id, ...d, total: job.total, lines: JSON.stringify(jobLines(job.id).map(l => [l.description, l.qty, l.rate, l.amount])), user_name: userName, at: now() });
  update('jobs', job.id, { approval_status: d.decision, approved_total: d.decision === 'Approved' ? job.total : null });
}
app.post('/api/jobs/:id/send-estimate', managers, inOneGo(req => {
  const job = visibleJob(req, req.params.id);
  mustBeOpen(job);
  if (!jobLines(job.id).length) throw new Problem('Add the work and parts first');
  update('jobs', job.id, { approval_status: 'Sent', ...(STATUSES.indexOf(job.work_status) < 3 ? { work_status: 'Approval pending' } : {}) });
}));
app.post('/api/jobs/:id/approval', managers, inOneGo(req => {
  const job = visibleJob(req, req.params.id);
  mustBeOpen(job);
  if (!jobLines(job.id).length) throw new Problem('Add the work and parts first');
  const d = readFields({ decision: ['Answer*', ['Approved', 'Declined']], by_name: ['Who answered*'], method: ['How*', ['In person', 'Phone call', 'WhatsApp', 'SMS']], note: ['Note'] }, req.body);
  recordDecision(job, d, req.user.full_name);
}));

/* invoices and payments */
app.get('/api/invoices', office, handle(() => all("SELECT i.id,i.invoice_no,i.job_id,i.date,i.taxable,i.tax,i.total,i.paid,i.status,i.credit_note_no,ROUND(CASE WHEN i.cancelled_date IS NULL THEN i.total-i.paid ELSE 0 END,2) balance, j.job_no, j.kind, COALESCE(c.name, j.buyer_name) customer_name, c.phone, v.registration FROM invoices i LEFT JOIN jobs j ON j.id=i.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN vehicles v ON v.id=j.vehicle_id ORDER BY i.id DESC")));
app.post('/api/jobs/:id/invoice', office, inOneGo((req, res) => { const inv = createInvoice(visibleJob(req, req.params.id), req.body || {}); return { id: inv.id, invoice_no: inv.invoice_no, total: inv.total, paid: get('SELECT paid FROM invoices WHERE id=?', inv.id).paid }; }));
app.post('/api/invoices/:id/cancel', managers, inOneGo(req => { const i = cancelInvoice(req.params.id, readValue('text', req.body.reason, 'Reason'));
  const sale = get("SELECT * FROM jobs WHERE id=? AND kind='Counter'", i.job_id);
  if (sale) { // goods sold over the counter come back into stock
    for (const l of jobLines(sale.id)) if (l.inventory_id) moveStock(l.inventory_id, l.qty, 'Returned from sale', { cost: l.unit_cost, reference: sale.job_no, notes: l.description });
    update('jobs', sale.id, { work_status: 'Cancelled' });
  }
  return { credit_note_no: i.credit_note_no }; }));
app.get('/api/payments', office, handle(() => all('SELECT p.*, j.job_no, COALESCE(c.name, j.buyer_name) customer_name FROM payments p LEFT JOIN jobs j ON j.id=p.job_id LEFT JOIN customers c ON c.id=j.customer_id ORDER BY p.id DESC')));
const paymentFields = { amount: ['Amount*', 'number'], mode: ['Paid by*', MODES], date: ['Date', 'date'], reference: ['Reference'] };
function readPayment(body) {
  const d = readFields(paymentFields, body);
  d.amount = round2(d.amount); d.date = d.date || today();
  if (d.amount <= 0) throw new Problem('Enter an amount more than 0');
  if (d.date > today()) throw new Problem('The date can’t be in the future');
  return d;
}
app.post('/api/jobs/:id/payment', office, inOneGo(req => {
  const job = visibleJob(req, req.params.id), refund = req.body.kind === 'Refund', d = readPayment(req.body), inv = activeInvoice(job.id);
  if (refund) { if (d.amount > job.paid) throw new Problem(`Only ₹${job.paid} has been paid`); d.amount = -d.amount; }
  else {
    if (job.work_status === 'Cancelled') throw new Problem('This job is cancelled');
    if (inv && d.amount > round2(inv.total - job.paid)) throw new Problem(job.paid >= inv.total ? 'This invoice is already fully paid' : `Only ₹${round2(inv.total - job.paid)} is left to pay`);
  }
  insert('payments', { ...d, job_id: job.id, kind: refund ? 'Refund' : inv ? 'Payment' : 'Advance', user_name: req.user.full_name });
  syncJob(job.id);
  const j = get('SELECT total,paid FROM jobs WHERE id=?', job.id);
  return { ...j, balance: round2(j.total - j.paid) };
}));
app.post('/api/payments/:id/void', managers, inOneGo(req => {
  const p = found(get('SELECT * FROM payments WHERE id=?', req.params.id), 'Payment'), reason = readValue('text', req.body.reason, 'Reason');
  if (p.voided) throw new Problem('This entry is already removed');
  if (!reason) throw new Problem('Give a reason');
  update('payments', p.id, { voided: 1, void_reason: reason });
  if (get('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE job_id=? AND voided=0', p.job_id).n < -0.001) throw new Problem('Money from this payment was already refunded. Remove the refund first.');
  const inv = activeInvoice(p.job_id), paid = get('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE job_id=? AND voided=0', p.job_id).n;
  if (p.amount < 0 && inv && paid > inv.total + 0.001) throw new Problem('That would make the invoice overpaid');
  syncJob(p.job_id);
}));

/* printable documents */
async function documentFor(type, id, customerId) {
  const s = settings(), jobRow = jobId => found(get(`${JOB_LIST} WHERE j.id=?${customerId ? ' AND j.customer_id=' + Number(customerId) : ''}`, jobId), 'Document');
  if (type === 'invoice') {
    const i = found(get('SELECT * FROM invoices WHERE id=?', id), 'Invoice');
    if (customerId) jobRow(i.job_id);
    const snap = JSON.parse(i.snapshot || '{}'), balance = i.cancelled_date ? 0 : round2(i.total - i.paid);
    const link = balance > 0 && s.upi_id ? `upi://pay?${new URLSearchParams({ pa: s.upi_id, pn: snap.business?.name || '', am: balance.toFixed(2), cu: 'INR', tn: i.invoice_no })}`.replace(/\+/g, '%20') : '';
    const { snapshot, ...invoice } = i;
    return { type, ...snap, invoice: { ...invoice, balance, place_name: STATES[i.place_of_supply] || '' }, lines: all('SELECT line_type,description,hsn,qty,rate,amount,discount,taxable,gst_rate,cgst,sgst,igst FROM invoice_lines WHERE invoice_id=? ORDER BY id', id), upi_link: link, qr: link ? await QRCode.toDataURL(link, { margin: 1, width: 260 }) : '' };
  }
  if (!['estimate', 'jobcard'].includes(type) || (customerId && type === 'jobcard')) throw new Problem('Document not found', 404);
  const job = jobRow(id), customer = get('SELECT name,phone,address,gstin FROM customers WHERE id=?', job.customer_id) || {}, vehicle = get('SELECT registration,make_model,fuel,vin FROM vehicles WHERE id=?', job.vehicle_id) || {};
  if (customerId && job.approval_status === 'Not sent') throw new Problem('The estimate isn’t ready yet', 404);
  const place = placeOfSupply(customer, s), c = calculate(jobLines(job.id), job.discount, { scheme: s.scheme, interstate: s.scheme === 'regular' && place !== s.state });
  const { job_no, date, promised_date, odometer, fuel_level, complaint, diagnosis, priority, staff_name, approval_status } = job;
  return { type, business: businessDetails(s), customer, vehicle: { ...vehicle, odometer }, job: { job_no, date, promised_date, fuel_level, complaint, diagnosis, priority, staff_name, approval_status }, scheme: s.scheme, terms: s.estimate_terms, totals: { ...c, lines: undefined },
    lines: c.lines.map(({ line_type, description, hsn, qty, rate, amount, gst_rate }) => ({ line_type, description, hsn, qty, rate, amount, gst_rate })), approval: get('SELECT decision,total,by_name,method,at FROM approvals WHERE job_id=? ORDER BY id DESC', job.id), inspections: customerId ? [] : all('SELECT item,condition,notes FROM inspections WHERE job_id=?', job.id) };
}
app.get('/api/documents/:type/:id', office, handle(req => documentFor(req.params.type, req.params.id)));

/* photos */
const PHOTO_TYPES = { 'image/jpeg': ['jpg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff], 'image/png': ['png', b => b.subarray(1, 4).toString() === 'PNG'], 'image/webp': ['webp', b => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP'] };
function sendPhoto(p, res, next) { if (!p || !fs.existsSync(path.join(UPLOADS, p.filename))) return next(new Problem('Photo not found', 404)); res.type(p.mime).sendFile(path.join(UPLOADS, p.filename)); }
app.post('/api/jobs/:id/photos', role('owner', 'manager', 'mechanic'), express.raw({ type: Object.keys(PHOTO_TYPES), limit: '8mb' }), handle(req => {
  const job = visibleJob(req, req.params.id), mime = String(req.headers['content-type']).split(';')[0], [ext, looksRight] = PHOTO_TYPES[mime] || [];
  if (!ext || !Buffer.isBuffer(req.body) || req.body.length < 12 || !looksRight(req.body)) throw new Problem('Choose a JPG, PNG or WebP photo');
  if (!['Before', 'During', 'After'].includes(req.query.stage)) throw new Problem('Choose Before, During or After');
  const filename = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS, filename), req.body);
  return { id: insert('photos', { job_id: job.id, stage: req.query.stage, filename, mime, caption: String(req.query.caption || '').slice(0, 200), user_id: req.user.id }) };
}));
app.get('/api/photos/:id', (req, res, next) => { try { const p = found(get('SELECT * FROM photos WHERE id=?', req.params.id), 'Photo'); visibleJob(req, p.job_id); sendPhoto(p, res, next); } catch (e) { next(e); } });
app.delete('/api/photos/:id', role('owner', 'manager', 'mechanic'), handle(req => {
  const p = found(get('SELECT * FROM photos WHERE id=?', req.params.id), 'Photo');
  visibleJob(req, p.job_id);
  if (isMechanic(req) && p.user_id !== req.user.id) throw new Problem('You can only delete photos you added', 403);
  run('DELETE FROM photos WHERE id=?', p.id);
  fs.rmSync(path.join(UPLOADS, p.filename), { force: true });
}));

app.post('/api/bookings/:id/convert', managers, inOneGo(req => {
  const b = found(get('SELECT * FROM bookings WHERE id=?', req.params.id), 'Booking');
  if (b.job_id || b.status === 'Converted') throw new Problem('This booking already became a job');
  if (b.status === 'Cancelled') throw new Problem('This booking was cancelled');
  const who = findOrCreate({ name: b.customer_name, phone: b.phone, registration: req.body?.registration || b.vehicle_number, make_model: b.vehicle_model }, req.body?.override);
  const job = createJob({ ...who, complaint: [b.service_type, b.notes].filter(Boolean).join(': ') || 'Service' });
  update('bookings', b.id, { status: 'Converted', job_id: job.id });
  return { job_id: job.id, job_no: job.job_no };
}));

/* ---------- counter sales, packages, customer page, import, reorder ---------- */
app.get('/api/counter-sales', office, handle(() => all("SELECT j.id,j.job_no,j.date,j.total,j.paid,j.work_status,COALESCE(c.name,j.buyer_name) customer_name,c.phone,(SELECT GROUP_CONCAT(l.description,', ') FROM job_lines l WHERE l.job_id=j.id) items,(SELECT id FROM invoices i WHERE i.job_id=j.id ORDER BY i.id DESC LIMIT 1) invoice_id,(SELECT invoice_no FROM invoices i WHERE i.job_id=j.id ORDER BY i.id DESC LIMIT 1) invoice_no,(SELECT status FROM invoices i WHERE i.job_id=j.id ORDER BY i.id DESC LIMIT 1) status FROM jobs j LEFT JOIN customers c ON c.id=j.customer_id WHERE j.kind='Counter' ORDER BY j.id DESC")));
app.post('/api/counter-sales', office, inOneGo((req, res) => {
  const d = readFields({ customer_id: ['Customer', { ref: 'customers' }], buyer_name: ['Name'], phone: ['Mobile number', 'phone'], discount: ['Discount', 'number'], mode: ['Payment*', [...MODES, 'Pay later']], reference: ['Reference'] }, req.body), items = readItems(req.body.items);
  if (d.phone && d.phone.length !== 10) throw new Problem('Enter a 10-digit mobile number');
  let customer_id = d.customer_id || null;
  if (!customer_id && d.phone) customer_id = get('SELECT id FROM customers WHERE phone=? ORDER BY id', d.phone)?.id || (d.buyer_name ? insert('customers', { name: d.buyer_name.slice(0, 100), phone: d.phone }) : null);
  if (!customer_id && d.phone) throw new Problem('Enter the customer’s name');
  if (!customer_id && d.mode === 'Pay later') throw new Problem('To pay later, choose a customer or enter a name and mobile number');
  const job_no = 'BG-CS-' + String(nextNumber('sale')).padStart(4, '0');
  const id = res.locals.id = insert('jobs', { job_no, kind: 'Counter', date: today(), delivered_at: today(), work_status: 'Delivered', complaint: 'Counter sale', customer_id, buyer_name: customer_id ? null : d.buyer_name || 'Walk-in customer' });
  const sale = () => get('SELECT * FROM jobs WHERE id=?', id);
  for (const item of items) addLine(req, sale(), item);
  const subtotal = round2(jobLines(id).reduce((n, l) => n + l.amount, 0));
  if ((d.discount || 0) > subtotal) throw new Problem('The discount is more than the total');
  update('jobs', id, { discount: d.discount || 0 });
  syncJob(id);
  const inv = createInvoice(sale(), { override: req.body.override });
  if (d.mode !== 'Pay later' && inv.total > 0) { insert('payments', { job_id: id, date: today(), amount: inv.total, mode: d.mode, reference: d.reference || null, kind: 'Payment', user_name: req.user.full_name }); syncJob(id); }
  return { id, job_no, invoice_id: inv.id, invoice_no: inv.invoice_no, total: inv.total };
}));
// Reads rows of { item: 'p12' (part) or 's3' (service), qty, rate }.
function readItems(list) {
  if (!Array.isArray(list) || !list.length) throw new Problem('Add at least one item');
  if (list.length > 100) throw new Problem('That is too many items');
  return list.map(x => {
    const m = /^([ps])(\d+)$/.exec(x?.item || ''), qty = readValue('number', x?.qty, 'Quantity'), rate = readValue('number', x?.rate, 'Price');
    if (!m || !get(`SELECT 1 FROM ${m[1] === 'p' ? 'inventory' : 'services'} WHERE id=?`, Number(m[2]))) throw new Problem('Choose a part or service in every row');
    if (!qty) throw new Problem('Quantity must be more than 0');
    return { line_type: m[1] === 'p' ? 'Part' : 'Service', inventory_id: m[1] === 'p' ? Number(m[2]) : null, service_id: m[1] === 's' ? Number(m[2]) : null, qty, rate };
  });
}

const packageItems = id => all('SELECT x.*, COALESCE(s.name,i.name) name, COALESCE(x.rate,s.price,i.sale_price,0) price, i.stock, i.unit FROM package_items x LEFT JOIN services s ON s.id=x.service_id LEFT JOIN inventory i ON i.id=x.inventory_id WHERE x.package_id=? ORDER BY x.id', id);
app.get('/api/packages', handle(req => all('SELECT * FROM packages ORDER BY active DESC, name').map(p => {
  const items = packageItems(p.id);
  return isMechanic(req) ? { ...p, items: items.map(({ name, qty, stock, inventory_id }) => ({ name, qty, stock, inventory_id })) } : { ...p, items, price: round2(items.reduce((n, x) => n + x.qty * x.price, 0)) };
})));
const savePackage = (req, id) => {
  const d = readFields({ name: ['Name*'], active: ['In use', 'flag'] }, req.body), items = readItems(req.body.items);
  if (get('SELECT 1 FROM packages WHERE lower(name)=lower(?) AND id<>?', d.name, id || 0)) throw new Problem('A package with that name already exists');
  if (id) update('packages', id, d); else id = insert('packages', d);
  run('DELETE FROM package_items WHERE package_id=?', id);
  for (const { service_id, inventory_id, qty, rate } of items) insert('package_items', { package_id: id, service_id, inventory_id, qty, rate });
  return { id };
};
const onePackage = req => found(get('SELECT * FROM packages WHERE id=?', req.params.id), 'Package');
app.post('/api/packages', managers, inOneGo(req => savePackage(req)));
app.put('/api/packages/:id', managers, inOneGo(req => savePackage(req, onePackage(req).id)));
app.delete('/api/packages/:id', managers, inOneGo(req => { run('DELETE FROM packages WHERE id=?', onePackage(req).id); }));
app.post('/api/jobs/:id/packages', role('owner', 'manager', 'mechanic'), inOneGo(req => {
  const job = visibleJob(req, req.params.id), p = found(get('SELECT * FROM packages WHERE id=? AND active=1', Number(req.body.package_id)), 'Package');
  mustBeOpen(job);
  // The package's own prices apply, whoever adds it.
  for (const x of packageItems(p.id)) { addLine(req, job, { line_type: x.inventory_id ? 'Part' : 'Service', inventory_id: x.inventory_id, service_id: x.service_id, qty: x.qty }); if (x.rate !== null) { const l = get('SELECT * FROM job_lines WHERE job_id=? ORDER BY id DESC LIMIT 1', job.id); update('job_lines', l.id, { rate: x.rate, amount: round2(l.qty * x.rate) }); } }
  syncJob(job.id);
}));

app.get('/api/customers/:id/overview', office, handle(req => {
  const customer = found(get('SELECT * FROM customers WHERE id=?', req.params.id), 'Customer'), id = customer.id;
  const invoices = all('SELECT i.id,i.invoice_no,i.date,i.total,i.paid,i.status,i.credit_note_no,ROUND(CASE WHEN i.cancelled_date IS NULL THEN i.total-i.paid ELSE 0 END,2) balance,j.id job_id,j.job_no FROM invoices i JOIN jobs j ON j.id=i.job_id WHERE j.customer_id=? ORDER BY i.id DESC', id);
  return { customer, invoices, vehicles: all('SELECT * FROM vehicles WHERE customer_id=? ORDER BY id DESC', id), jobs: all(`${JOB_LIST} WHERE j.customer_id=? ORDER BY j.id DESC`, id),
    payments: all('SELECT p.*, j.job_no FROM payments p JOIN jobs j ON j.id=p.job_id WHERE j.customer_id=? ORDER BY p.id DESC', id),
    owes: round2(invoices.reduce((n, i) => n + i.balance, 0)), billed: round2(invoices.filter(i => !i.credit_note_no).reduce((n, i) => n + i.total, 0)),
    // Money paid on jobs that have no active invoice yet.
    advance: round2(get('SELECT COALESCE(SUM(j.paid),0) n FROM jobs j WHERE j.customer_id=? AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id=j.id AND i.cancelled_date IS NULL)', id).n) };
}));

const importers = {
  customers(row) {
    const d = readFields({ name: ['Name*'], phone: ['Mobile', 'phone'], email: ['Email'], address: ['Address'], gstin: ['GSTIN', 'gstin'] }, row), v = readFields({ registration: ['Registration'], make_model: ['Make and model'], fuel: ['Fuel', ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid']], odometer: ['Odometer', 'whole'] }, row);
    if (d.phone && d.phone.length !== 10) throw new Problem('Mobile: enter 10 digits');
    if (v.registration && !plate(v.registration)) throw new Problem('Registration: not readable');
    let c = d.phone ? get('SELECT * FROM customers WHERE phone=? AND lower(name)=lower(?)', d.phone, d.name) || get('SELECT * FROM customers WHERE phone=?', d.phone) : get('SELECT * FROM customers WHERE phone IS NULL AND lower(name)=lower(?)', d.name), added = !c;
    if (!c) c = { id: insert('customers', d) };
    if (v.registration) {
      const known = findVehicle(v.registration);
      if (known && known.customer_id !== c.id) throw new Problem(`${known.registration} already belongs to another customer`);
      if (!known) { insert('vehicles', { ...v, registration: v.registration.toUpperCase(), customer_id: c.id }); added = true; }
    }
    return added;
  },
  parts(row) {
    const { stock, ...fields } = { ...resources.inventory.fields, stock: ['Stock', 'number'] };
    delete fields.active;
    const d = readFields(fields, row), qty = readValue('number', row.stock, 'Stock');
    if (d.gst_rate > 40) throw new Problem('GST rate: check the number');
    if (d.sku ? get('SELECT 1 FROM inventory WHERE lower(sku)=lower(?)', d.sku) : get('SELECT 1 FROM inventory WHERE lower(name)=lower(?)', d.name)) return false;
    const id = insert('inventory', d);
    if (qty) moveStock(id, qty, 'Opening stock');
    return true;
  }
};
app.post('/api/import/:kind', managers, handle((req, res) => {
  const add = Object.hasOwn(importers, req.params.kind) && importers[req.params.kind], list = req.body.rows;
  if (!add) throw new Problem('Not found', 404);
  if (!Array.isArray(list) || !list.length) throw new Problem('No rows were found in that file');
  if (list.length > 5000) throw new Problem('Import up to 5,000 rows at a time');
  const out = { added: 0, already: 0, problems: [] }, preview = new Error('preview');
  try {
    db.transaction(() => {
      list.forEach((row, i) => { try { db.transaction(() => { if (add(row && typeof row === 'object' ? row : {})) out.added++; else out.already++; })(); } catch (e) { if (!(e instanceof Problem)) throw e; out.problems.push({ row: Number(row?.row) || i + 2, name: String(row?.name || '').slice(0, 80), error: e.message }); } });
      if (!req.body.save) throw preview; // a preview is undone again
    })();
  } catch (e) { if (e !== preview) throw e; }
  res.locals.quiet = !req.body.save;
  res.locals.detail = `Imported ${out.added} ${req.params.kind}, ${out.already} already there, ${out.problems.length} with problems`;
  return out;
}));

app.get('/api/reorder', office, handle(() => all(`SELECT i.id,i.name,i.sku,i.unit,i.stock,i.min_stock,i.cost,i.supplier,
  (SELECT COALESCE(SUM(l.qty),0) FROM purchase_lines l JOIN purchases p ON p.id=l.purchase_id WHERE l.inventory_id=i.id AND p.received_at IS NULL) on_order,
  COALESCE((SELECT p.supplier_id FROM purchase_lines l JOIN purchases p ON p.id=l.purchase_id WHERE l.inventory_id=i.id ORDER BY p.id DESC LIMIT 1),(SELECT s.id FROM suppliers s WHERE lower(s.name)=lower(i.supplier))) supplier_id
  FROM inventory i WHERE i.active=1 AND i.stock<=i.min_stock ORDER BY i.name`).map(p => ({ ...p, suggested: Math.max(0, Math.ceil(Math.max(1, p.min_stock * 2 - p.stock) - p.on_order)) }))));
app.post('/api/reorder', office, inOneGo((req, res) => {
  const { supplier_id } = readFields({ supplier_id: ['Supplier*', { ref: 'suppliers' }] }, req.body), items = readItems(req.body.items);
  if (items.some(x => !x.inventory_id)) throw new Problem('Choose parts only');
  const id = res.locals.id = insert('purchases', { date: today(), supplier_id, purchase_no: 'BG-PO-' + String(nextNumber('purchase')).padStart(4, '0'), status: 'Draft' });
  for (const x of items) { const p = get('SELECT * FROM inventory WHERE id=?', x.inventory_id), amount = round2(x.qty * (p.cost || 0)); insert('purchase_lines', { purchase_id: id, inventory_id: p.id, qty: x.qty, cost: p.cost || 0, gst_rate: p.gst_rate || 0, amount, tax: round2(amount * (p.gst_rate || 0) / 100) }); }
  totalPurchase(id);
  return { id };
}));

/* ---------- purchases ---------- */
const purchaseFields = { supplier_id: ['Supplier*', { ref: 'suppliers' }], date: ['Date', 'date'], invoice_ref: ['Supplier’s bill number'], notes: ['Notes'] };
const PURCHASES = 'SELECT p.*, ROUND(p.total-p.paid,2) balance, s.name supplier_name, s.phone supplier_phone FROM purchases p LEFT JOIN suppliers s ON s.id=p.supplier_id';
const onePurchase = id => found(get(`${PURCHASES} WHERE p.id=?`, id), 'Purchase');
const openPurchase = id => { const p = onePurchase(id); if (p.received_at) throw new Problem('This purchase is already received, so it can’t be changed'); return p; };
const totalPurchase = id => { const s = get('SELECT COALESCE(SUM(amount),0) a, COALESCE(SUM(tax),0) t FROM purchase_lines WHERE purchase_id=?', id); update('purchases', id, { subtotal: round2(s.a), tax: round2(s.t), total: round2(s.a + s.t) }); };
app.get('/api/purchases', office, handle(() => all(`${PURCHASES} ORDER BY p.id DESC`)));
app.post('/api/purchases', office, inOneGo((req, res) => {
  const data = readFields(purchaseFields, req.body), purchase_no = 'BG-PO-' + String(nextNumber('purchase')).padStart(4, '0');
  const id = res.locals.id = insert('purchases', { date: today(), ...data, purchase_no, status: req.body.status === 'Ordered' ? 'Ordered' : 'Draft' });
  return { id, purchase_no };
}));
app.get('/api/purchases/:id', office, handle(req => { const p = onePurchase(req.params.id); return { purchase: p, lines: all('SELECT l.*, i.name item_name, i.unit FROM purchase_lines l LEFT JOIN inventory i ON i.id=l.inventory_id WHERE purchase_id=? ORDER BY l.id', p.id), payments: all('SELECT * FROM supplier_payments WHERE purchase_id=? ORDER BY id', p.id) }; }));
app.put('/api/purchases/:id', office, inOneGo(req => { const p = openPurchase(req.params.id); update('purchases', p.id, readFields({ ...purchaseFields, status: ['Status', ['Draft', 'Ordered']] }, req.body, true)); }));
app.delete('/api/purchases/:id', owner, inOneGo(req => { const p = openPurchase(req.params.id); if (get('SELECT 1 FROM supplier_payments WHERE purchase_id=?', p.id)) throw new Problem('A payment is recorded against this purchase'); run('DELETE FROM purchase_lines WHERE purchase_id=?', p.id); run('DELETE FROM purchases WHERE id=?', p.id); }));
app.post('/api/purchases/:id/lines', office, inOneGo(req => {
  const p = openPurchase(req.params.id), d = readFields({ inventory_id: ['Part', { ref: 'inventory' }], description: ['Description'], qty: ['Quantity*', 'number'], cost: ['Cost each*', 'number'], gst_rate: ['GST rate', 'number'] }, req.body);
  if (!d.qty) throw new Problem('Quantity must be more than 0');
  if (!d.inventory_id && !d.description) throw new Problem('Choose a part or describe the item');
  if (d.gst_rate > 40) throw new Problem('Check the GST rate');
  const amount = round2(d.qty * d.cost);
  insert('purchase_lines', { ...d, purchase_id: p.id, amount, tax: round2(amount * (d.gst_rate || 0) / 100) });
  totalPurchase(p.id);
}));
app.delete('/api/purchases/:id/lines/:line', office, inOneGo(req => { const p = openPurchase(req.params.id); run('DELETE FROM purchase_lines WHERE id=? AND purchase_id=?', req.params.line, p.id); totalPurchase(p.id); }));
app.post('/api/purchases/:id/receive', office, inOneGo(req => {
  const p = openPurchase(req.params.id), lines = all('SELECT * FROM purchase_lines WHERE purchase_id=?', p.id), claimsGst = settings().scheme === 'regular';
  if (!lines.length) throw new Problem('Add the items you bought first');
  for (const l of lines) if (l.inventory_id) {
    const unit = (l.amount + (claimsGst ? 0 : l.tax)) / l.qty, item = get('SELECT * FROM inventory WHERE id=?', l.inventory_id), had = Math.max(0, item.stock);
    moveStock(item.id, l.qty, 'Purchase receipt', { cost: round2(unit), reference: p.purchase_no });
    update('inventory', item.id, { cost: round2((had * (item.cost || 0) + l.qty * unit) / (had + l.qty)) });
  }
  update('purchases', p.id, { status: 'Received', received_at: today() });
}));
// For a purchase received by mistake: takes the stock out again and reopens the purchase.
app.post('/api/purchases/:id/undo-receive', managers, inOneGo(req => {
  const p = onePurchase(req.params.id);
  if (!p.received_at) throw new Problem('This purchase hasn’t been received');
  if (p.paid > 0) throw new Problem('Remove the payments to the supplier first');
  const received = all("SELECT * FROM stock_movements WHERE reference=? AND movement_type IN ('Purchase receipt','Receipt undone') ORDER BY id DESC", p.purchase_no);
  for (const m of received.slice(0, Math.max(0, received.findIndex(x => x.movement_type === 'Receipt undone')) || received.length)) {
    const item = moveStock(m.inventory_id, -m.qty, 'Receipt undone', { cost: m.unit_cost, reference: p.purchase_no }), left = item.stock - m.qty;
    if (left > 0) update('inventory', item.id, { cost: Math.max(0, round2((item.stock * item.cost - m.qty * m.unit_cost) / left)) });
  }
  update('purchases', p.id, { status: 'Draft', received_at: null });
}));
app.delete('/api/supplier_payments/:id', managers, inOneGo(req => {
  const x = found(get('SELECT * FROM supplier_payments WHERE id=?', req.params.id), 'Payment');
  run('DELETE FROM supplier_payments WHERE id=?', x.id);
  if (x.purchase_id) { const p = onePurchase(x.purchase_id); update('purchases', p.id, { paid: round2(p.paid - x.amount) }); }
}));
app.get('/api/suppliers/:id/payments', office, handle(req => all('SELECT * FROM supplier_payments WHERE supplier_id=? AND purchase_id IS NULL ORDER BY id DESC', req.params.id)));
app.post('/api/purchases/:id/payment', office, inOneGo(req => {
  const p = onePurchase(req.params.id), d = readPayment(req.body);
  if (d.amount > p.balance) throw new Problem(`Only ₹${p.balance} is left to pay`);
  insert('supplier_payments', { ...d, purchase_id: p.id, supplier_id: p.supplier_id });
  update('purchases', p.id, { paid: round2(p.paid + d.amount) });
}));
app.post('/api/suppliers/:id/payment', office, inOneGo(req => {
  const s = found(get('SELECT * FROM suppliers WHERE id=?', req.params.id), 'Supplier'), d = readPayment(req.body);
  const left = round2((s.opening_balance || 0) - get('SELECT COALESCE(SUM(amount),0) n FROM supplier_payments WHERE supplier_id=? AND purchase_id IS NULL', s.id).n);
  if (d.amount > left) throw new Problem(left > 0 ? `Only ₹${left} of the opening balance is left. Pay newer bills from the purchase itself.` : 'The opening balance is already paid. Pay newer bills from the purchase itself.');
  insert('supplier_payments', { ...d, supplier_id: s.id });
}));

/* ---------- attendance and salaries ---------- */
const hoursBetween = (a, b) => { if (!a || !b) return 0; const [h1, m1] = a.split(':').map(Number), [h2, m2] = b.split(':').map(Number); let mins = h2 * 60 + m2 - h1 * 60 - m1; if (mins < 0) mins += 1440; return round2(mins / 60); };
const shiftFields = { staff_id: ['Staff member*', { ref: 'staff' }], date: ['Date*', 'date'], check_in: ['Check-in*', 'time'], check_out: ['Check-out', 'time'], notes: ['Notes'] };
const myStaffId = req => { if (!req.user.staff_id) throw new Problem('Your login isn’t linked to a staff record yet. Ask the owner to link it under Staff logins.'); return req.user.staff_id; };
const openShift = staffId => get('SELECT * FROM shifts WHERE staff_id=? AND check_out IS NULL AND date>=? ORDER BY id DESC', staffId, today(new Date(Date.now() - 86400000)));
app.get('/api/shifts', handle(req => { const rows = all('SELECT h.*, s.name staff_name FROM shifts h LEFT JOIN staff s ON s.id=h.staff_id ORDER BY h.date DESC, h.id DESC').filter(h => office_(req) || h.staff_id === req.user.staff_id); return { rows, linked: !!req.user.staff_id, open: req.user.staff_id ? openShift(req.user.staff_id) || null : null }; }));
const office_ = req => !isMechanic(req);
app.post('/api/shifts/check-in', inOneGo(req => { const staff_id = myStaffId(req); if (openShift(staff_id)) throw new Problem('You are already checked in'); insert('shifts', { staff_id, date: today(), check_in: clock() }); }));
app.post('/api/shifts/check-out', inOneGo(req => { const s = openShift(myStaffId(req)); if (!s) throw new Problem('Check in first'); const check_out = clock(); update('shifts', s.id, { check_out, hours: hoursBetween(s.check_in, check_out) }); }));
app.post('/api/shifts', managers, inOneGo(req => { const d = readFields(shiftFields, req.body); insert('shifts', { ...d, hours: hoursBetween(d.check_in, d.check_out) }); }));
app.put('/api/shifts/:id', managers, inOneGo(req => { const s = found(get('SELECT * FROM shifts WHERE id=?', req.params.id), 'Entry'), d = { ...s, ...readFields(shiftFields, req.body, true) }; update('shifts', s.id, { staff_id: d.staff_id, date: d.date, check_in: d.check_in, check_out: d.check_out, notes: d.notes, hours: hoursBetween(d.check_in, d.check_out) }); }));
app.delete('/api/shifts/:id', owner, handle(req => { run('DELETE FROM shifts WHERE id=?', req.params.id); }));

const readMonth = v => { if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v || '')) throw new Problem('Choose a month'); return v; };
const payroll = role('owner', 'accountant');
app.get('/api/salaries', payroll, handle(req => salarySheet(readMonth(req.query.month))));
app.post('/api/salaries', payroll, inOneGo((req, res) => {
  const month = readMonth(req.body.month), s = salarySheet(month).find(x => x.id === Number(req.body.staff_id));
  if (!s) throw new Problem('Choose a staff member');
  if (s.paid) throw new Problem(`${s.name} is already paid for this month`);
  if (month > today().slice(0, 7)) throw new Problem('That month hasn’t started yet');
  const d = readFields({ base: ['Basic pay*', 'number'], commission: ['Commission', 'number'], bonus: ['Bonus', 'number'], deductions: ['Deductions', 'number'], mode: ['Paid by*', MODES], notes: ['Notes'] }, req.body);
  const net = round2((d.base || 0) + (d.commission || 0) + (d.bonus || 0) - (d.deductions || 0));
  if (net <= 0) throw new Problem('The amount to pay must be more than 0');
  const id = res.locals.id = insert('salary_payments', { ...d, staff_id: s.id, month, net, date: today() });
  insert('expenses', { date: today(), category: 'Salary', description: `${s.name}, ${month}`, amount: net, payment_mode: d.mode, salary_id: id });
  return { net };
}));
app.delete('/api/salaries/:id', owner, inOneGo(req => { found(get('SELECT 1 FROM salary_payments WHERE id=?', req.params.id), 'Salary payment'); run('DELETE FROM expenses WHERE salary_id=?', req.params.id); run('DELETE FROM salary_payments WHERE id=?', req.params.id); }));

/* ---------- reminders, dashboard, reports ---------- */
const daysAhead = n => today(new Date(Date.now() + n * 86400000));
function reminders() {
  const until = daysAhead(30), out = [];
  const last = (kind, id, due) => get('SELECT at, user_name FROM reminder_log WHERE kind=? AND ref_id=? AND due IS ? ORDER BY id DESC', kind, id, due ?? null) || {};
  for (const v of all('SELECT v.*, c.name customer_name, c.phone FROM vehicles v JOIN customers c ON c.id=v.customer_id')) {
    const base = { ref_id: v.id, vehicle_id: v.id, registration: v.registration, make_model: v.make_model, customer_name: v.customer_name, phone: v.phone };
    for (const [kind, due] of [['Service', v.next_service_date], ['Insurance', v.insurance_expiry], ['PUC', v.puc_expiry]]) if (due && due <= until) out.push({ ...base, kind, due, ...last(kind, v.id, due) });
    if (v.next_service_km && v.odometer >= v.next_service_km && !(v.next_service_date && v.next_service_date <= until)) out.push({ ...base, kind: 'Service', due: null, km: v.next_service_km, ...last('Service', v.id, null) });
  }
  for (const i of all('SELECT i.id,i.invoice_no,i.date,ROUND(i.total-i.paid,2) balance,j.id job_id,c.name customer_name,c.phone,v.registration,v.make_model FROM invoices i JOIN jobs j ON j.id=i.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN vehicles v ON v.id=j.vehicle_id WHERE i.cancelled_date IS NULL AND i.total-i.paid>0.004')) out.push({ ...i, id: undefined, ref_id: i.id, kind: 'Payment', due: i.date, ...last('Payment', i.id, i.date) });
  return out.sort((a, b) => (a.due || '').localeCompare(b.due || ''));
}
app.get('/api/reminders', office, handle(() => reminders()));
app.post('/api/reminders/log', office, inOneGo(req => { const d = readFields({ kind: ['Kind*', ['Service', 'Insurance', 'PUC', 'Payment']], ref_id: ['Record*', 'whole'], due: ['Due', 'date'] }, req.body); insert('reminder_log', { ...d, due: d.due ?? null, user_name: req.user.full_name, at: now() }); }));

app.get('/api/dashboard', handle(req => {
  const jobs = all(`${JOB_LIST} WHERE j.kind='Job' ORDER BY j.id DESC`).filter(j => mine(req, j)), open = jobs.filter(j => !['Delivered', 'Cancelled'].includes(j.work_status));
  const count = q => get(q).n, base = { openJobs: open.length, dueToday: open.filter(j => j.promised_date && j.promised_date <= today()).length, recent: jobs.slice(0, 8).map(j => hideMoney(req, { ...j })) };
  if (isMechanic(req)) return base;
  return { ...base,
    waitingApproval: open.filter(j => ['Sent', 'Re-approval needed'].includes(j.approval_status)).length,
    collectedToday: get('SELECT COALESCE(ROUND(SUM(amount),2),0) n FROM payments WHERE voided=0 AND date=?', today()).n,
    owed: get('SELECT COALESCE(ROUND(SUM(total-paid),2),0) n FROM invoices WHERE cancelled_date IS NULL').n,
    newBookings: count("SELECT COUNT(*) n FROM bookings WHERE status='Requested'"), reminders: reminders().filter(r => !r.at).length,
    low: all('SELECT id,name,stock,min_stock,unit FROM inventory WHERE active=1 AND stock<=min_stock ORDER BY stock') };
}));
app.get('/api/reports', office, handle(req => { const { from, to } = req.query; if (!isDate(from || '') || !isDate(to || '') || from > to) throw new Problem('Choose a valid date range'); return report(from, to); }));

/* ---------- pages and errors ---------- */
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
for (const page of ['website', 'portal', 'print']) app.get('/' + page, (req, res) => res.sendFile(path.join(__dirname, 'public', page + '.html')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof Problem) return res.status(err.status).json({ error: err.message, ...err.extra });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That file is too big' });
  if (err.status === 400) return res.status(400).json({ error: 'The request could not be read' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong and nothing was saved. Try again.' });
});

const port = process.env.PORT || 3000;
app.listen(port, () => { console.log(`Black Gold running at http://localhost:${port}`); startDailyBackup(); });
