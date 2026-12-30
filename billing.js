// Prices, GST, stock and job totals. Every money figure in the app is worked out here.
const { get, all, run, insert, update, nextNumber, today, round2 } = require('./db');

class Problem extends Error { constructor(message, status = 400, extra = {}) { super(message); this.status = status; this.extra = extra; } }
// Asks the person to confirm; the screen sends the same request again with override:true.
const confirmFirst = message => new Problem(message, 409, { confirm: true });

const STATES = { '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory' };

function validGstin(value) {
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value) || !STATES[value.slice(0, 2)]) return false;
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = chars.indexOf(value[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + p % 36; }
  return chars[(36 - sum % 36) % 36] === value[14];
}

const SETTING_KEYS = ['business_name', 'address', 'phone', 'email', 'gstin', 'gst_scheme', 'invoice_prefix', 'default_sac', 'upi_id', 'bank_details', 'invoice_terms', 'estimate_terms', 'website_url', 'site_phone', 'site_whatsapp', 'site_address', 'site_hours', 'site_map', 'bookings_per_day'];
function settings() {
  const s = Object.fromEntries(SETTING_KEYS.map(k => [k, '']));
  for (const r of all('SELECT key,value FROM app_settings')) if (r.key in s) s[r.key] = r.value || '';
  s.scheme = !s.gstin ? 'none' : s.gst_scheme === 'composition' ? 'composition' : 'regular';
  s.state = s.gstin.slice(0, 2);
  return s;
}

const isLabour = l => ['Labour', 'Service'].includes(l.line_type);

// Shares the discount across lines, then works out GST line by line.
function calculate(lines, discount, { scheme, interstate }) {
  const subtotal = round2(lines.reduce((n, l) => n + l.amount, 0));
  const off = Math.min(Math.max(0, round2(discount || 0)), subtotal);
  let left = off;
  const out = lines.map((l, i) => {
    const share = i === lines.length - 1 ? left : Math.min(left, round2(subtotal ? off * l.amount / subtotal : 0));
    left = round2(left - share);
    const taxable = round2(l.amount - share), rate = scheme === 'regular' ? Number(l.gst_rate || 0) : 0;
    const half = interstate ? 0 : round2(taxable * rate / 200);
    return { ...l, discount: share, taxable, gst_rate: rate, cgst: half, sgst: half, igst: interstate ? round2(taxable * rate / 100) : 0 };
  });
  const sum = k => round2(out.reduce((n, l) => n + l[k], 0));
  const t = { subtotal, discount: off, taxable: sum('taxable'), cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst') };
  t.tax = round2(t.cgst + t.sgst + t.igst);
  const exact = round2(t.taxable + t.tax);
  t.total = Math.round(exact);
  t.round_off = round2(t.total - exact);
  return { lines: out, ...t };
}

const jobLines = id => all('SELECT * FROM job_lines WHERE job_id=? ORDER BY id', id);
const activeInvoice = jobId => get('SELECT * FROM invoices WHERE job_id=? AND cancelled_date IS NULL ORDER BY id DESC', jobId);
function placeOfSupply(customer, s) { const g = customer?.gstin || ''; return STATES[g.slice(0, 2)] ? g.slice(0, 2) : s.state; }

// The one place that sets a job's totals, its paid amount and its invoice's status.
function syncJob(jobId) {
  const job = get('SELECT * FROM jobs WHERE id=?', jobId), inv = activeInvoice(jobId);
  const paid = round2(get('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE job_id=? AND voided=0', jobId).n);
  if (inv) {
    update('invoices', inv.id, { paid, status: paid >= inv.total ? 'Paid' : paid > 0 ? 'Part paid' : 'Unpaid' });
    update('jobs', jobId, { paid, total: inv.total, tax: inv.tax });
    return;
  }
  const s = settings(), customer = get('SELECT * FROM customers WHERE id=?', job.customer_id);
  const lines = jobLines(jobId), c = calculate(lines, job.discount, { scheme: s.scheme, interstate: s.scheme === 'regular' && placeOfSupply(customer, s) !== s.state });
  const labour = round2(lines.filter(isLabour).reduce((n, l) => n + l.amount, 0));
  const change = { paid, labour, parts: round2(c.subtotal - labour), tax: c.tax, total: c.total };
  if (job.approval_status === 'Approved' && c.total > job.approved_total) change.approval_status = 'Re-approval needed';
  if (job.approval_status === 'Re-approval needed' && c.total <= job.approved_total) change.approval_status = 'Approved';
  update('jobs', jobId, change);
}

function moveStock(itemId, qty, type, { cost, reference = '', notes = '' } = {}) {
  const item = get('SELECT * FROM inventory WHERE id=?', itemId);
  if (!item) throw new Problem('That part is no longer in the inventory');
  const stock = Math.round((item.stock + qty) * 1000) / 1000;
  if (qty < 0 && stock < 0) throw new Problem(`Only ${item.stock} ${item.unit || ''} of ${item.name} in stock`);
  update('inventory', itemId, { stock });
  insert('stock_movements', { inventory_id: itemId, date: today(), movement_type: type, qty, unit_cost: cost ?? item.cost ?? 0, reference, notes });
  return item;
}

function financialYear(date) { const [y, m] = date.split('-').map(Number), start = m >= 4 ? y : y - 1; return `${start % 100}`.padStart(2, '0') + '-' + `${(start + 1) % 100}`.padStart(2, '0'); }
function documentNumber(kind, prefix) { const fy = financialYear(today()); return `${prefix}/${fy}/${String(nextNumber(`${kind}:${fy}`)).padStart(4, '0')}`; }

const businessDetails = s => ({ name: s.business_name || 'Black Gold Mechanic Works', address: s.address, phone: s.phone, email: s.email, gstin: s.gstin, state: STATES[s.state] || '', bank_details: s.bank_details });

function createInvoice(job, body) {
  if (activeInvoice(job.id)) throw new Problem('This job already has an invoice');
  if (job.work_status === 'Cancelled') throw new Problem('A cancelled job can’t be invoiced');
  const source = jobLines(job.id), s = settings();
  if (!source.length) throw new Problem('Add the work and parts to the job first');
  const customer = get('SELECT * FROM customers WHERE id=?', job.customer_id), vehicle = get('SELECT * FROM vehicles WHERE id=?', job.vehicle_id);
  const counter = job.kind === 'Counter';
  if (!customer && !counter) throw new Problem('Choose a customer for this job first');
  if (s.gstin && (!s.business_name || !s.address)) throw new Problem('Add your business name and address in Settings before making a GST invoice');
  const place = s.scheme === 'none' ? '' : body.place_of_supply || placeOfSupply(customer, s);
  if (place && !STATES[place]) throw new Problem('Choose a valid state');
  if (!body.override) {
    const issues = [];
    if (!counter && job.approval_status !== 'Approved') issues.push('The customer has not approved this amount.');
    if (source.some(l => !l.rate)) issues.push('Some lines have no price.');
    if (s.scheme === 'regular' && source.some(l => !l.hsn)) issues.push('Some lines have no HSN/SAC code.');
    if (issues.length) throw confirmFirst(issues.join(' ') + ' Make the invoice anyway? After this, the lines are locked.');
  }
  const c = calculate(source, job.discount, { scheme: s.scheme, interstate: s.scheme === 'regular' && place !== s.state });
  const snapshot = JSON.stringify({ business: businessDetails(s), customer: customer ? { name: customer.name, phone: customer.phone, address: customer.address, gstin: customer.gstin } : { name: job.buyer_name || 'Walk-in customer' }, vehicle: { registration: vehicle?.registration, make_model: vehicle?.make_model, odometer: job.odometer }, job_no: job.job_no, terms: s.invoice_terms });
  const id = insert('invoices', { invoice_no: documentNumber('invoice', s.invoice_prefix || 'BG'), job_id: job.id, date: today(), subtotal: c.subtotal, discount: c.discount, taxable: c.taxable, cgst: c.cgst, sgst: c.sgst, igst: c.igst, tax: c.tax, round_off: c.round_off, total: c.total, paid: 0, status: 'Unpaid', scheme: s.scheme, place_of_supply: place, snapshot });
  for (const l of c.lines) insert('invoice_lines', { invoice_id: id, line_type: l.line_type, description: l.description, hsn: l.hsn, qty: l.qty, rate: l.rate, amount: l.amount, discount: l.discount, taxable: l.taxable, gst_rate: l.gst_rate, cgst: l.cgst, sgst: l.sgst, igst: l.igst, unit_cost: l.unit_cost || 0 });
  syncJob(job.id);
  return get('SELECT * FROM invoices WHERE id=?', id);
}

// A cancelled invoice keeps its number and gets a full credit note dated today, so past months never change.
function cancelInvoice(id, reason) {
  const inv = get('SELECT * FROM invoices WHERE id=?', id);
  if (!inv) throw new Problem('Invoice not found', 404);
  if (inv.cancelled_date) throw new Problem('This invoice is already cancelled');
  if (!reason) throw new Problem('Give a reason for cancelling');
  update('invoices', id, { cancelled_date: today(), cancel_reason: reason, credit_note_no: documentNumber('credit', 'CN'), status: 'Cancelled', paid: 0 });
  if (inv.job_id && get('SELECT 1 FROM jobs WHERE id=?', inv.job_id)) syncJob(inv.job_id);
  return get('SELECT * FROM invoices WHERE id=?', id);
}

const monthEnd = month => { const [y, m] = month.split('-').map(Number); return `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`; };

// Invoices dated in the period count as +1; credit notes dated in the period count as -1.
function billedLines(from, to) {
  const q = (sign, col) => all(`SELECT ${sign} sign, l.*, i.invoice_no, i.credit_note_no, i.scheme, i.round_off, i.total, i.job_id, i.snapshot, i.place_of_supply, i.date, j.job_no, j.assigned_to, v.registration, COALESCE(c.name, j.buyer_name) customer_name
    FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id LEFT JOIN jobs j ON j.id=i.job_id LEFT JOIN vehicles v ON v.id=j.vehicle_id LEFT JOIN customers c ON c.id=j.customer_id WHERE i.${col} BETWEEN ? AND ? ORDER BY i.id, l.id`, from, to);
  return [...q(1, 'date'), ...q(-1, 'cancelled_date')];
}

function report(from, to) {
  const lines = billedLines(from, to), sum = (rows, f) => round2(rows.reduce((n, r) => n + f(r), 0));
  const group = (rows, key, make) => { const m = new Map(); for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, make(r)); const g = m.get(k); g.taxable = round2(g.taxable + r.sign * r.taxable); for (const t of ['cgst', 'sgst', 'igst', 'qty']) if (t in g) g[t] = round2(g[t] + r.sign * r[t]); if ('cost' in g) g.cost = round2(g.cost + r.sign * r.qty * r.unit_cost); } return [...m.values()]; };
  const docs = [...new Map(lines.map(l => [`${l.sign}:${l.invoice_id}`, l])).values()];
  const regular = lines.filter(l => l.scheme === 'regular');
  const range = (q, ...p) => get(q, from, to, ...p).n || 0;
  const sales = sum(lines, l => l.sign * l.taxable), cogs = sum(lines, l => l.sign * l.qty * l.unit_cost), rounding = sum(docs, d => d.sign * d.round_off);
  const expenses = all('SELECT category, ROUND(SUM(amount),2) amount FROM expenses WHERE date BETWEEN ? AND ? GROUP BY category ORDER BY amount DESC', from, to);
  const spent = sum(expenses, e => e.amount);
  const claimsGst = settings().scheme === 'regular';
  const otherPurchases = round2(range(`SELECT SUM(l.amount${claimsGst ? '' : '+l.tax'}) n FROM purchase_lines l JOIN purchases p ON p.id=l.purchase_id WHERE l.inventory_id IS NULL AND p.received_at BETWEEN ? AND ?`));
  const stockLoss = round2(-range("SELECT SUM(qty*unit_cost) n FROM stock_movements WHERE movement_type='Adjustment' AND date BETWEEN ? AND ?"));
  const gross = round2(sales + rounding - cogs);
  return {
    from, to, scheme: settings().scheme,
    sales, rounding, cogs, gross_profit: gross, expenses, expenses_total: spent, other_purchases: otherPurchases, stock_loss: stockLoss,
    net_profit: round2(gross - spent - otherPurchases - stockLoss),
    invoice_count: docs.filter(d => d.sign > 0).length, credit_note_count: docs.filter(d => d.sign < 0).length,
    collections: all('SELECT mode, ROUND(SUM(amount),2) amount FROM payments WHERE voided=0 AND date BETWEEN ? AND ? GROUP BY mode', from, to),
    gst: {
      by_rate: group(regular, l => l.gst_rate, l => ({ gst_rate: l.gst_rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 })).sort((a, b) => a.gst_rate - b.gst_rate),
      by_hsn: group(regular, l => `${l.hsn || ''}|${l.gst_rate}`, l => ({ hsn: l.hsn || 'Missing', gst_rate: l.gst_rate, qty: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 })),
      documents: group(regular, l => `${l.sign}:${l.invoice_id}`, l => { const c = JSON.parse(l.snapshot).customer; return { number: l.sign > 0 ? l.invoice_no : l.credit_note_no, type: l.sign > 0 ? 'Invoice' : `Credit note for ${l.invoice_no}`, customer: c.name, gstin: c.gstin || '', place_of_supply: STATES[l.place_of_supply] || '', taxable: 0, cgst: 0, sgst: 0, igst: 0 }; }),
      on_purchases: claimsGst ? round2(range('SELECT SUM(tax) n FROM purchases WHERE received_at BETWEEN ? AND ?')) : 0
    },
    jobs: group(lines, l => l.job_id, l => ({ job_id: l.job_id, job_no: l.job_no, customer: l.customer_name, registration: l.registration, taxable: 0, cost: 0 })).map(j => ({ ...j, profit: round2(j.taxable - j.cost) })),
    now: {
      receivables: get('SELECT COALESCE(ROUND(SUM(total-paid),2),0) n FROM invoices WHERE cancelled_date IS NULL').n,
      payables: round2(get('SELECT COALESCE(SUM(total),0) n FROM purchases WHERE received_at IS NOT NULL').n + get('SELECT COALESCE(SUM(opening_balance),0) n FROM suppliers').n - get('SELECT COALESCE(SUM(amount),0) n FROM supplier_payments').n),
      stock_value: round2(get('SELECT COALESCE(SUM(stock*cost),0) n FROM inventory').n)
    }
  };
}

function salarySheet(month) {
  const from = month + '-01', to = monthEnd(month), lines = billedLines(from, to).filter(isLabour);
  return all('SELECT * FROM staff ORDER BY active DESC, name').map(s => {
    const paid = get('SELECT * FROM salary_payments WHERE staff_id=? AND month=?', s.id, month);
    const days = get('SELECT COUNT(DISTINCT date) n FROM shifts WHERE staff_id=? AND check_in IS NOT NULL AND date BETWEEN ? AND ?', s.id, from, to).n;
    const jobs = get('SELECT COUNT(*) n FROM jobs WHERE assigned_to=? AND delivered_at BETWEEN ? AND ?', String(s.id), from, to).n;
    const labour = round2(lines.filter(l => l.assigned_to === String(s.id)).reduce((n, l) => n + l.sign * l.taxable, 0));
    const base = s.pay_type === 'Daily' ? round2(days * s.rate) : s.pay_type === 'Per job' ? round2(jobs * s.rate) : Number(s.rate || 0);
    return { id: s.id, name: s.name, role: s.role, active: s.active, pay_type: s.pay_type, rate: s.rate, days, jobs, labour, commission_rate: s.commission_rate, base, commission: Math.max(0, round2(labour * (s.commission_rate || 0) / 100)), paid };
  }).filter(s => s.active || s.paid || s.labour);
}

module.exports = { Problem, confirmFirst, STATES, SETTING_KEYS, validGstin, settings, calculate, jobLines, activeInvoice, placeOfSupply, syncJob, moveStock, businessDetails, createInvoice, cancelInvoice, report, salarySheet };
