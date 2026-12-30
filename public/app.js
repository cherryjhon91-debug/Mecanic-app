'use strict';
/* ---------- basics ---------- */
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const money = n => (n < 0 ? '−₹' : '₹') + Math.abs(Number(n || 0)).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const pad = n => String(n).padStart(2, '0');
const isoDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const day = v => { if (!v) return '—'; const [y, m, d] = v.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }); };
let token = localStorage.getItem('bg_token') || '', me = null, rows = [], routeNo = 0;

async function api(path, method = 'GET', body) {
  const raw = body instanceof Blob;
  let r;
  try { r = await fetch('/api/' + path, { method, headers: { ...(raw ? { 'Content-Type': body.type } : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) }); }
  catch { throw Error('Can’t reach the workshop system. Check that it is running.'); }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && me) { signedOut('Your session ended. Sign in again.'); throw Object.assign(Error('Please sign in again'), { quiet: true }); }
  if (!r.ok) throw Object.assign(Error(d.error || 'That didn’t work. Try again.'), { confirm: d.confirm });
  return d;
}
// Sends a change. When the server asks "are you sure?", shows the question and sends it again.
async function send(path, method = 'POST', body = {}) {
  try { return await api(path, method, body); }
  catch (e) { if (!e.confirm) throw e; if (!await ask(e.message, 'Yes, continue')) throw Object.assign(Error('Stopped'), { quiet: true }); return api(path, method, { ...body, override: true }); }
}
let toastTimer;
function toast(text, bad) { const t = $('#toast'); t.textContent = text; t.className = bad ? 'show bad' : 'show'; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.className = '', bad ? 7000 : 3500); }

/* ---------- dialogs and forms ---------- */
const stack = [];
function openDialog(html, { wide } = {}) {
  // Forms can open a question on top of themselves, so each dialog is its own element.
  const d = document.createElement('dialog');
  d.className = wide ? 'wide' : '';
  d.innerHTML = html;
  document.body.append(d); stack.push(d); d.showModal();
  d.addEventListener('close', () => { stack.splice(stack.indexOf(d), 1); d.remove(); });
  d.addEventListener('click', e => { if (e.target.closest('[data-close]')) d.close(); });
  return d;
}
const closeDialogs = () => [...stack].forEach(d => d.close());
function ask(question, yes = 'Yes', danger) {
  return new Promise(done => {
    const d = openDialog(`<h2>Please confirm</h2><p>${esc(question)}</p><div class="modal-foot"><button type="button" class="outline" data-close>Go back</button><button type="button" class="${danger ? 'danger' : 'primary'}" data-yes>${esc(yes)}</button></div>`);
    let answer = false;
    d.querySelector('[data-yes]').onclick = () => { answer = true; d.close(); };
    d.addEventListener('close', () => done(answer));
  });
}
const F = (key, label, type = 'text', extra = {}) => ({ key, label, type, ...extra });
function control(f, value) {
  const id = 'f_' + f.key, attrs = `id="${id}" name="${f.key}" ${f.required ? 'required' : ''} ${f.auto ? `autocomplete="${f.auto}"` : 'autocomplete="off"'}`;
  if (f.type === 'items') return `<div class="items" id="${id}"></div>`;
  if (f.type === 'textarea') return `<textarea ${attrs}>${esc(value)}</textarea>`;
  if (f.type === 'check') return `<input type="checkbox" ${attrs} ${value ? 'checked' : ''}>`;
  if (f.type === 'select') return `<select ${attrs}>${f.required && value !== '' ? '' : `<option value="">${esc(f.empty || 'Choose')}</option>`}${f.options.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`; }).join('')}</select>`;
  if (f.type === 'money' || f.type === 'number') return `<input ${attrs} type="number" step="any" min="0" inputmode="decimal" value="${esc(value)}">`;
  return `<input ${attrs} type="${f.type}" value="${esc(value)}" ${f.max ? `max="${f.max}"` : ''} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ''}>`;
}
// Shows a form; `save` gets the values. The form stays open, with the message, if saving fails.
function form(title, fields, { values = {}, button = 'Save', note = '', ready, save }) {
  const d = openDialog(`<form><h2>${esc(title)}</h2>${note ? `<p class="muted">${esc(note)}</p>` : ''}<div class="form-grid">${fields.map(f => `<div class="field ${['textarea', 'items'].includes(f.type) || f.full ? 'full' : ''} ${f.type === 'check' ? 'check' : ''}" data-field="${f.key}"><label for="f_${f.key}">${esc(f.label)}${f.required ? ' <span aria-hidden="true">*</span>' : ''}</label>${control(f, f.key in values ? values[f.key] ?? '' : f.value ?? '')}${f.hint ? `<small>${esc(f.hint)}</small>` : ''}</div>`).join('')}</div><div class="login-error" role="alert"></div><div class="modal-foot"><button type="button" class="outline" data-close>Cancel</button><button class="primary">${esc(button)}</button></div></form>`);
  const el = d.querySelector('form'), error = d.querySelector('.login-error'), go = d.querySelector('button.primary');
  for (const f of fields) if (f.type === 'items') itemRows(el.querySelector('#f_' + f.key), f.options, values[f.key] || []);
  ready?.(el);
  el.addEventListener('submit', async e => {
    e.preventDefault(); if (go.disabled) return; error.textContent = ''; go.disabled = true;
    const data = {};
    for (const f of fields) { if (f.type === 'items') { data[f.key] = readItemRows(el.querySelector('#f_' + f.key)); continue; } const i = el.elements.namedItem(f.key); if (!i.closest('.field').hidden) data[f.key] = f.type === 'check' ? (i.checked ? 1 : 0) : i.value.trim() === '' ? null : f.type === 'password' ? i.value : i.value.trim(); }
    try { await save(data); d.close(); } catch (err) { if (!err.quiet) error.textContent = err.message; else if (!me) d.close(); }
    go.disabled = false;
  });
}
// A list of rows, each with a part or service, a quantity and a price.
function itemRows(box, options, start) {
  box.innerHTML = '<div class="item-list"></div><div class="row"><button type="button" class="outline">Add another item</button><span class="muted"></span></div>';
  const list = box.firstChild, sum = box.querySelector('span'), price = v => options.find(o => o[0] === v)?.[2] || 0;
  const total = () => { sum.textContent = `${money(readItemRows(box).reduce((n, x) => n + Number(x.qty || 0) * (x.rate === null ? price(x.item) : Number(x.rate)), 0))} before GST`; };
  const add = x => {
    const row = document.createElement('div'); row.className = 'item-row';
    row.innerHTML = `<select aria-label="Part or service"><option value="">Choose a part or service</option>${options.map(o => `<option value="${esc(o[0])}" ${o[0] === x.item ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select><input type="number" step="any" min="0" aria-label="Quantity" placeholder="Qty" value="${esc(x.qty ?? 1)}"><input type="number" step="any" min="0" aria-label="Price before GST" placeholder="Price" value="${esc(x.rate ?? '')}"><button type="button" class="link" aria-label="Remove this item">Remove</button>`;
    const [select, , rate] = row.children, hint = () => { rate.placeholder = select.value ? String(price(select.value)) : 'Price'; };
    select.onchange = () => { rate.value = ''; hint(); total(); }; row.oninput = total;
    row.querySelector('button').onclick = () => { row.remove(); if (!list.children.length) add({}); total(); };
    list.append(row); hint(); total();
  };
  box.querySelector('.row button').onclick = () => { add({}); list.lastChild.firstChild.focus(); };
  (start.length ? start : [{}]).forEach(add);
}
const readItemRows = box => [...box.querySelectorAll('.item-row')].map(r => ({ item: r.children[0].value, qty: r.children[1].value, rate: r.children[2].value === '' ? null : r.children[2].value })).filter(x => x.item);
async function itemOptions() {
  const [parts, services] = await Promise.all([api('parts'), api('services')]);
  return [...parts.map(p => ['p' + p.id, `${p.name}${p.sku ? ' ' + p.sku : ''} (${p.stock} ${p.unit || ''} left)`, p.sale_price]), ...services.filter(s => s.active).map(s => ['s' + s.id, `${s.name} (service)`, s.price])];
}
const showField = (el, key, on) => { const box = el.querySelector(`[data-field="${key}"]`), i = el.elements.namedItem(key); box.hidden = !on; i.disabled = !on; };

/* ---------- small building blocks ---------- */
const GREEN = ['Delivered', 'Paid', 'Ready for delivery', 'Approved', 'Active', 'Received stock', 'Converted', 'Good', 'Connected'], RED = ['Urgent', 'Cancelled', 'Unpaid', 'Declined', 'Re-approval needed', 'Disabled', 'Replace immediately', 'Overdue', 'Expired', 'Void'], GOLD = ['In progress', 'Quality check', 'Inspection', 'Part paid', 'Sent', 'High', 'Needs attention', 'Monitor', 'Ordered', 'Requested', 'Approval pending', 'Estimate pending', 'Due soon'];
const pill = s => `<span class="pill ${GREEN.includes(s) ? 'green' : RED.includes(s) ? 'red' : GOLD.includes(s) ? 'gold' : ''}">${esc(s || '—')}</span>`;
const btn = (label, action, data = {}, cls = 'link') => `<button type="button" class="${cls}" data-do="${action}" ${Object.entries(data).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ')}>${esc(label)}</button>`;
const link = (label, href) => `<a class="link" href="${href}">${esc(label)}</a>`;
const panel = (title, body, side = '') => `<div class="panel"><div class="panel-head"><h3>${esc(title)}</h3><div class="row">${side}</div></div>${body}</div>`;
const stat = (label, value, foot, href) => `<${href ? `a href="${href}"` : 'div'} class="stat"><div class="stat-head">${esc(label)}</div><div class="stat-value">${value}</div><div class="stat-foot">${esc(foot || '')}</div></${href ? 'a' : 'div'}>`;
const table = (heads, body, empty) => body.length ? `<div class="table-wrap"><table><thead><tr>${heads.map(h => `<th${h.startsWith('#') ? ' class="num"' : ''}>${esc(h.replace('#', ''))}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map((c, i) => `<td${heads[i]?.startsWith('#') ? ' class="num"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : `<div class="empty">${esc(empty)}</div>`;
const facts = list => `<dl class="facts">${list.filter(x => x).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
const can = (...roles) => roles.includes(me.role);
const manages = () => can('owner', 'manager'), office = () => !can('mechanic');
const portalLink = () => (/^(localhost|127\.)/.test(location.hostname) ? '' : location.origin + '/portal');
function whatsapp(phone, text) { const d = String(phone || '').replace(/\D/g, ''); return `https://wa.me/${d.length === 10 ? '91' + d : d}?text=${encodeURIComponent(text)}`; }
const waLink = (label, phone, text, extra = '') => phone ? `<a class="outline wa" target="_blank" rel="noopener" href="${esc(whatsapp(phone, text))}" ${extra}>${esc(label)}</a>` : '';
function download(name, content, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(content instanceof Blob ? content : new Blob(['\ufeff' + content], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
// A leading = + - @ would run as a formula in Excel, so text like that gets a quote in front.
const csvCell = v => { let s = String(v ?? ''); if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
const csv = (name, data) => { if (!data.length) return toast('There is nothing to export', true); const keys = Object.keys(data[0]).filter(k => typeof data[0][k] !== 'object' || data[0][k] === null); download(`black-gold-${name}.csv`, [keys.join(','), ...data.map(r => keys.map(k => csvCell(r[k])).join(','))].join('\r\n'), 'text/csv;charset=utf-8'); };
async function photoUrl(id) { const r = await fetch('/api/photos/' + id, { headers: { Authorization: 'Bearer ' + token } }); if (!r.ok) throw Error(); return URL.createObjectURL(await r.blob()); }

/* ---------- simple list pages ---------- */
const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque'], GST = [['0', '0%'], ['5', '5%'], ['12', '12%'], ['18', '18%'], ['28', '28%'], ['40', '40%']];
const gstField = (hint = 'Check the right rate with your accountant') => F('gst_rate', 'GST rate', 'select', { options: GST, value: 18, required: true, hint });
const customerOptions = async () => (await api('customers')).map(c => [c.id, `${c.name}${c.phone ? ', ' + c.phone : ''}`]);
const jobOptions = async () => (await api('jobs')).map(j => [j.id, `${j.job_no}, ${j.registration || 'no vehicle'}`]);
const activeBox = F('active', 'In use', 'check', { value: 1 });
const lists = {
  customers: { one: 'customer', heads: ['Name', 'Mobile', '#Vehicles', '#Owes', ''], row: c => [`<a href="#/customers/${c.id}"><b>${esc(c.name)}</b></a>${c.gstin ? `<div class="muted">${esc(c.gstin)}</div>` : ''}`, esc(c.phone || '—'), c.vehicles, money(c.owes), btn('Portal code', 'portalCode', { id: c.id })],
    fields: () => [F('name', 'Name', 'text', { required: true }), F('phone', 'Mobile number', 'tel'), F('email', 'Email', 'email'), F('gstin', 'Customer GSTIN', 'text', { hint: 'Only for business customers' }), F('address', 'Address', 'textarea'), F('notes', 'Notes', 'textarea')] },
  vehicles: { one: 'vehicle', heads: ['Registration', 'Vehicle', 'Customer', '#Odometer', 'Next service', ''], row: v => [`<a href="#/vehicles/${v.id}"><b>${esc(v.registration)}</b></a>`, esc([v.make_model, v.fuel].filter(Boolean).join(', ') || '—'), esc(v.customer_name || '—'), Number(v.odometer || 0).toLocaleString('en-IN') + ' km', day(v.next_service_date), link('History', '#/vehicles/' + v.id)],
    fields: async () => [F('customer_id', 'Customer', 'select', { options: await customerOptions(), required: true }), F('registration', 'Registration number', 'text', { required: true }), F('make_model', 'Make and model'), F('fuel', 'Fuel', 'select', { options: ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid'] }), F('odometer', 'Odometer (km)', 'number'), F('vin', 'Chassis number'), F('insurance_expiry', 'Insurance expires', 'date'), F('puc_expiry', 'PUC expires', 'date'), F('next_service_date', 'Next service date', 'date'), F('next_service_km', 'Next service at (km)', 'number')] },
  bookings: { one: 'booking', heads: ['Booking', 'Customer', 'Vehicle', 'Service', 'Wanted on', 'Status', ''], row: b => [esc(b.booking_no), `<b>${esc(b.customer_name)}</b><div class="muted">${esc(b.phone)}</div>`, esc([b.vehicle_number, b.vehicle_model].filter(Boolean).join(', ') || '—'), `${esc(b.service_type || '—')}${b.notes ? `<div class="muted wrap">${esc(b.notes)}</div>` : ''}`, `${day(b.preferred_date)} ${esc(b.preferred_time || '')}`, pill(b.status), b.job_id ? link('Open ' + b.job_no, '#/jobs/' + b.job_id) : (manages() && b.status !== 'Cancelled' ? btn('Create job', 'convert', { id: b.id }) : '') + (b.status !== 'Cancelled' ? ' ' + `<a class="link" target="_blank" rel="noopener" href="${esc(whatsapp(b.phone, `Hello ${b.customer_name}, your booking ${b.booking_no} with Black Gold Mechanic Works is confirmed${b.preferred_date ? ' for ' + day(b.preferred_date) : ''}.`))}">WhatsApp</a>` : '')], editable: b => !b.job_id,
    fields: async b => { const services = [...new Set([...(await api('services')).map(s => s.name), b?.service_type, 'Other'].filter(Boolean))]; return [F('customer_name', 'Customer name', 'text', { required: true }), F('phone', 'Mobile number', 'tel', { required: true }), F('vehicle_number', 'Vehicle registration'), F('vehicle_model', 'Vehicle model'), F('service_type', 'Service', 'select', { options: services }), F('preferred_date', 'Date wanted', 'date'), F('preferred_time', 'Time wanted'), ...(b ? [F('status', 'Status', 'select', { options: ['Requested', 'Confirmed', 'Arrived', 'Cancelled'], required: true })] : []), F('notes', 'Notes', 'textarea')]; } },
  services: { one: 'service', heads: ['Service', 'Type', '#Price', '#GST', 'SAC', 'Time', 'In use'], row: s => [`<b>${esc(s.name)}</b>`, esc(s.category || '—'), money(s.price), s.gst_rate + '%', esc(s.hsn || '—'), esc(s.duration || '—'), s.active ? 'Yes' : 'No'], note: 'These prices also show on your website.',
    fields: () => [F('name', 'Service name', 'text', { required: true }), F('category', 'Type', 'select', { options: ['Mechanical', 'Washing', 'Electrical', 'AC', 'Tyres', 'Detailing', 'Other'] }), F('price', 'Price before GST (₹)', 'money'), gstField(), F('hsn', 'SAC code', 'text', { hint: 'Ask your accountant' }), F('duration', 'Time needed'), activeBox] },
  inventory: { one: 'part', heads: ['Part', 'Type', '#In stock', '#Low level', '#Cost', '#Sells at', '#GST', ''], row: p => [`<b>${esc(p.name)}</b><div class="muted">${esc(p.sku || '')}${p.active ? '' : ' Not in use'}</div>`, esc(p.category || '—'), `${p.active && p.stock <= p.min_stock ? `<span class="pill red">${p.stock} ${esc(p.unit || '')}</span>` : `${p.stock} ${esc(p.unit || '')}`}`, p.min_stock, money(p.cost), money(p.sale_price), p.gst_rate + '%', manages() ? btn('Correct stock', 'adjust', { id: p.id }) : ''], note: 'Stock changes by itself when a part is used on a job or received from a supplier.',
    fields: p => [F('name', 'Part name', 'text', { required: true }), F('sku', 'Part code'), F('category', 'Type', 'select', { options: ['Engine oil', 'Filters', 'Brakes', 'Electrical', 'Tyres', 'Car care', 'Coolant', 'Spare parts', 'Consumables', 'Other'] }), F('unit', 'Unit', 'select', { options: ['Nos', 'Litre', 'Kg', 'Set', 'Pair', 'Box'], value: 'Nos', required: true }), ...(p ? [] : [F('stock', 'Stock you have now', 'number')]), F('min_stock', 'Warn me when stock falls to', 'number'), F('cost', 'Cost each (₹)', 'money'), F('sale_price', 'Selling price before GST (₹)', 'money'), gstField(), F('hsn', 'HSN code', 'text', { hint: 'Printed on the supplier’s bill' }), F('supplier', 'Usual supplier'), activeBox] },
  staff: { one: 'staff member', heads: ['Name', 'Role', 'Mobile', 'Pay', '#Commission', 'Working'], row: s => [`<b>${esc(s.name)}</b>`, esc(s.role || '—'), esc(s.phone || '—'), `${money(s.rate)} ${esc((s.pay_type || '').toLowerCase())}`, (s.commission_rate || 0) + '%', s.active ? 'Yes' : 'No'], note: 'To let someone sign in, add a login under Staff logins and link it to their name here.',
    fields: () => [F('name', 'Name', 'text', { required: true }), F('role', 'Role', 'select', { options: ['Mechanic', 'Technician', 'Washer', 'Service advisor', 'Store keeper', 'Accountant', 'Manager'] }), F('phone', 'Mobile number', 'tel'), F('pay_type', 'Paid', 'select', { options: ['Monthly', 'Daily', 'Per job'], value: 'Monthly', required: true }), F('rate', 'Amount per month, day or job (₹)', 'money'), F('commission_rate', 'Commission on labour (%)', 'number'), F('active', 'Working here', 'check', { value: 1 })] },
  suppliers: { one: 'supplier', heads: ['Supplier', 'Phone', 'GSTIN', '#You owe', ''], row: s => [`<b>${esc(s.name)}</b><div class="muted">${esc(s.contact_person || '')}</div>`, esc(s.phone || '—'), esc(s.gstin || '—'), money(s.balance), s.opening_balance ? btn('Pay old balance', 'supplierPay', { id: s.id }) + btn('Old payments', 'oldPayments', { id: s.id }) : ''],
    fields: () => [F('name', 'Supplier name', 'text', { required: true }), F('contact_person', 'Contact person'), F('phone', 'Phone', 'tel'), F('email', 'Email', 'email'), F('gstin', 'GSTIN'), F('opening_balance', 'Old balance you owe (₹)', 'money', { hint: 'From before using this system' }), F('address', 'Address', 'textarea')] },
  expenses: { one: 'expense', heads: ['Date', 'Type', 'Details', '#Amount', 'Paid by'], row: e => [day(e.date), esc(e.category), esc(e.description || '—'), money(e.amount), esc(e.payment_mode || '—')], editable: e => !e.salary_id, note: 'Enter parts you buy for stock under Purchases, not here.',
    fields: () => [F('date', 'Date', 'date', { value: isoDay(), required: true }), F('category', 'Type', 'select', { options: ['Rent', 'Electricity', 'Water', 'Tools', 'Consumables', 'Vehicle', 'Marketing', 'Other'], required: true }), F('amount', 'Amount (₹)', 'money', { required: true }), F('payment_mode', 'Paid by', 'select', { options: MODES }), F('description', 'Details', 'text', { full: true })] },
  inspections: { one: 'inspection', heads: ['Job', 'Vehicle', 'Checked', 'Condition', 'Notes'], row: i => [i.job_id ? link(i.job_no, '#/jobs/' + i.job_id) : '—', esc(i.registration || '—'), `<b>${esc(i.item)}</b>`, pill(i.condition), esc(i.notes || '')], fields: async (r, job) => [...(job ? [] : [F('job_id', 'Job', 'select', { options: await jobOptions(), required: true })]), F('item', 'What did you check?', 'text', { required: true }), F('condition', 'Condition', 'select', { options: ['Good', 'Monitor', 'Needs attention', 'Replace immediately'], required: true }), F('notes', 'Notes', 'textarea')], mechanic: true },
  warranties: { one: 'warranty', heads: ['Covered', 'Customer', 'Vehicle', 'Job', 'Ends', 'Status'], row: w => [`<b>${esc(w.item)}</b>`, esc(w.customer_name || '—'), esc(w.registration || '—'), w.job_id ? link(w.job_no || 'Job', '#/jobs/' + w.job_id) : '—', day(w.warranty_end), pill(w.status === 'Active' && w.warranty_end && w.warranty_end < isoDay() ? 'Expired' : w.status)], fields: async (r, job) => [...(job ? [] : [F('job_id', 'Job', 'select', { options: await jobOptions(), required: true })]), F('item', 'Covered part or work', 'text', { required: true }), F('warranty_start', 'Starts', 'date', { value: isoDay() }), F('warranty_end', 'Ends', 'date'), F('status', 'Status', 'select', { options: ['Active', 'Expired', 'Claimed', 'Void'], value: 'Active', required: true }), F('terms', 'Terms', 'textarea')] }
};
const mayWrite = t => manages() || (can('accountant') && ['expenses', 'suppliers'].includes(t)) || (can('mechanic') && !!lists[t].mechanic);
const searchBox = '<input class="search" type="search" id="search" placeholder="Search this list" aria-label="Search this list">';
async function listPage(t) {
  const c = lists[t], write = mayWrite(t);
  rows = await api(t);
  const edit = r => (c.editable && !c.editable(r)) ? '' : [write && btn('Edit', 'edit', { t, id: r.id }), can('owner') && btn('Delete', 'remove', { t, id: r.id })].filter(Boolean).join(' ');
  return `<div class="toolbar">${searchBox}${office() ? btn('Export to Excel', 'export', { name: t }, 'outline') : ''}${write ? btn(`Add ${c.one}`, 'add', { t }, 'primary') : ''}</div>${c.note ? `<p class="muted">${esc(c.note)}</p>` : ''}${IMPORTS[t] && manages() ? `<p>${btn('Import from Excel', 'importFile', { kind: t }, 'outline')}</p>` : ''}<div class="panel">${table([...c.heads, ''], rows.map(r => [...c.row(r), edit(r)]), `Nothing here yet.${write ? ` Use “Add ${c.one}” to start.` : ''}`)}</div>`;
}
async function editRecord(t, record, fixed = {}, preset = {}) {
  const c = lists[t];
  form(`${record ? 'Edit' : 'Add'} ${c.one}`, await c.fields(record, fixed.job_id), { values: record || preset, save: async data => { await send(t + (record ? '/' + record.id : ''), record ? 'PUT' : 'POST', { ...data, ...fixed }); toast('Saved'); refresh(); } });
}

/* ---------- pages ---------- */
const pages = {
  async dashboard() {
    const d = await api('dashboard');
    const recent = panel('Latest jobs', jobTable(d.recent), link('All jobs', '#/jobs'));
    if (!office()) return `<div class="stats">${stat('Open jobs', d.openJobs, 'Yours and unassigned', '#/jobs')}${stat('Due today or late', d.dueToday, '', '#/jobs')}</div>${recent}`;
    return `<div class="toolbar">${manages() ? btn('New job', 'newJob', {}, 'primary') : ''}</div><div class="stats">${stat('Open jobs', d.openJobs, `${d.dueToday} due today or late`, '#/jobs')}${stat('Collected today', money(d.collectedToday), 'Payments less refunds', '#/payments')}${stat('Customers owe', money(d.owed), 'Unpaid invoices, with GST', '#/invoices')}${stat('Waiting for approval', d.waitingApproval, 'Estimates sent', '#/jobs')}${stat('New bookings', d.newBookings, 'Not yet confirmed', '#/bookings')}${stat('Reminders to send', d.reminders, 'Service, insurance, PUC, payment', '#/reminders')}</div>
      <div class="dashboard-grid">${recent}${panel('Low stock', table(['Part', '#Left', '#Low level'], d.low.map(p => [`<b>${esc(p.name)}</b>`, `${p.stock} ${esc(p.unit || '')}`, p.min_stock]), 'No parts are running low.'), link('Reorder list', '#/reorder'))}</div>`;
  },
  async jobs(id) {
    if (id) return jobPage(id);
    rows = await api('jobs');
    return `<div class="toolbar">${searchBox}<select id="jobFilter" class="search" aria-label="Which jobs"><option value="open">Open jobs</option><option value="">All jobs</option>${['Approval pending', 'In progress', 'Ready for delivery', 'Delivered', 'Cancelled'].map(s => `<option>${s}</option>`).join('')}</select>${office() ? btn('Export to Excel', 'export', { name: 'jobs' }, 'outline') : ''}${manages() ? btn('New job', 'newJob', {}, 'primary') : ''}</div><div class="panel" id="jobList">${jobTable(rows.filter(isOpenJob))}</div>`;
  },
  async customers(id) {
    if (!id) return listPage('customers');
    const d = await api(`customers/${id}/overview`), c = d.customer;
    rows = [c];
    return `<div class="toolbar">${link('All customers', '#/customers')}${manages() ? btn('Edit customer', 'edit', { t: 'customers', id: c.id }, 'outline') + btn('Add vehicle', 'customerVehicle', { id: c.id }, 'outline') : ''}${btn('Portal code', 'portalCode', { id: c.id }, 'outline')}${d.owes > 0 ? waLink('WhatsApp balance', c.phone, `Hello ${c.name}, ${money(d.owes)} is still to be paid to Black Gold Mechanic Works. Unpaid: ${d.invoices.filter(i => i.balance > 0).map(i => `${i.invoice_no} (${money(i.balance)})`).join(', ')}.`) : ''}</div>
      <div class="stats">${stat('Owes', money(d.owes), 'Unpaid invoices, with GST')}${stat('Billed so far', money(d.billed), `${d.invoices.filter(i => !i.credit_note_no).length} invoices`)}${stat('Advance held', money(d.advance), 'Paid on work not invoiced')}${stat('Vehicles', d.vehicles.length, '')}</div>
      ${panel(c.name, facts([['Mobile', esc(c.phone || '—')], ['Email', esc(c.email || '—')], ['GSTIN', esc(c.gstin || '—')], ['Address', esc(c.address || '—')], c.notes && ['Notes', esc(c.notes)]]))}
      ${panel('Vehicles', table(['Registration', 'Vehicle', '#Odometer', 'Next service', ''], d.vehicles.map(v => [`<a href="#/vehicles/${v.id}"><b>${esc(v.registration)}</b></a>`, esc(v.make_model || '—'), Number(v.odometer || 0).toLocaleString('en-IN') + ' km', day(v.next_service_date), manages() ? btn('New job', 'newJob', { vehicle: v.id }) : '']), 'No vehicles yet.'))}
      ${panel('Jobs and purchases', jobTable(d.jobs))}
      ${panel('Invoices', table(['Invoice', 'Date', '#Total', '#Paid', '#Left', 'Status', ''], d.invoices.map(i => [`<b>${esc(i.invoice_no)}</b>`, day(i.date), money(i.total), money(i.paid), money(i.balance), pill(i.status), `${printLink('invoice', i.id, 'Print')} ${i.balance > 0 ? btn('Take payment', 'pay', { id: i.job_id, left: i.balance }) : ''}`]), 'No invoices yet.'))}
      ${panel('Payments', paymentTable(d.payments))}`;
  },
  async counter() {
    rows = await api('counter-sales');
    return `<div class="toolbar">${searchBox}${btn('Export to Excel', 'export', { name: 'counter-sales' }, 'outline')}${btn('New sale', 'counterSale', {}, 'primary')}</div><p class="muted">For parts, oil or a quick service sold without a job card. Stock, invoice and payment are saved together.</p><div class="panel">${table(['Sale', 'Date', 'Customer', 'Items', '#Total', '#Paid', 'Status', ''], rows.map(s => [link(s.job_no, '#/jobs/' + s.id), day(s.date), `${esc(s.customer_name)}<div class="muted">${esc(s.phone || '')}</div>`, `<div class="wrap">${esc(s.items)}</div>`, money(s.total), money(s.paid), pill(s.status), printLink('invoice', s.invoice_id, 'Print invoice')]), 'No counter sales yet. Use “New sale” to start.')}</div>`;
  },
  async calendar(month) {
    month = /^\d{4}-(0[1-9]|1[0-2])$/.test(month || '') ? month : isoDay().slice(0, 7);
    const d = await api('calendar?month=' + month), [y, m] = month.split('-').map(Number), first = new Date(y, m - 1, 1), days = new Date(y, m, 0).getDate(), near = n => isoDay(new Date(y, m - 1 + n, 1)).slice(0, 7);
    rows = [...d.bookings, ...d.undated];
    const item = b => { const text = `<b>${esc(b.preferred_time || 'Any time')}</b> ${esc(b.customer_name)}<br>${esc(b.service_type || '')} ${esc(b.vehicle_number || '')}`; return b.job_id ? `<a class="booking done" href="#/jobs/${b.job_id}">${text}<br>${esc(b.job_no)}</a>` : manages() ? `<button type="button" class="booking" data-do="edit" data-t="bookings" data-id="${b.id}">${text}</button>` : `<div class="booking">${text}</div>`; };
    const cells = Array.from({ length: days }, (_, i) => { const date = `${month}-${pad(i + 1)}`, list = d.bookings.filter(b => b.preferred_date === date), full = d.limit && list.length >= d.limit; return `<div class="cal-day ${list.length ? '' : 'none'} ${date === isoDay() ? 'today' : ''}"><div class="cal-date"><span><b>${i + 1}</b> <span class="cal-week">${new Date(y, m - 1, i + 1).toLocaleDateString('en-IN', { weekday: 'long' })}</span></span>${list.length ? `<span class="pill ${full ? 'red' : ''}">${list.length}${d.limit ? ' of ' + d.limit : ''}</span>` : ''}${manages() && date >= isoDay() ? `<button type="button" class="link" data-do="bookDay" data-date="${date}" aria-label="Add booking on ${day(date)}">Add</button>` : ''}</div>${list.map(item).join('')}</div>`; });
    return `<div class="toolbar"><a class="outline" href="#/calendar/${near(-1)}">Previous</a><h2 class="cal-title">${first.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</h2><a class="outline" href="#/calendar/${near(1)}">Next</a>${link('Today', '#/calendar')}${link('List view', '#/bookings')}${manages() ? btn('Add booking', 'add', { t: 'bookings' }, 'primary') : ''}</div>${d.limit ? '' : '<p class="muted">No daily limit is set. The owner can set one in Settings, and the website then stops taking bookings for a full day.</p>'}
      <div class="calendar"><div class="cal-head">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(x => `<span>${x}</span>`).join('')}</div><div class="cal-grid">${'<div class="cal-gap"></div>'.repeat((first.getDay() + 6) % 7)}${cells.join('')}</div>${d.bookings.length ? '' : '<div class="empty">No bookings this month.</div>'}</div>${d.undated.length ? panel('Bookings without a date', `<div class="undated">${d.undated.map(item).join('')}</div>`) : ''}`;
  },
  async packages() {
    rows = await api('packages');
    return `<div class="toolbar">${searchBox}${manages() ? btn('Add package', 'package', {}, 'primary') : ''}</div><p class="muted">Add a whole package to a job in one press. Parts come out of stock at that moment.</p><div class="panel">${table(['Package', 'What is in it', '#Price before GST', 'In use', ''], rows.map(p => [`<b>${esc(p.name)}</b>`, `<div class="wrap">${p.items.map(x => `${esc(x.name)}${x.qty !== 1 ? ' × ' + x.qty : ''}`).join('<br>')}</div>`, money(p.price), p.active ? 'Yes' : 'No', manages() ? btn('Edit', 'package', { id: p.id }) + btn('Delete', 'remove', { t: 'packages', id: p.id }) : '']), 'No packages yet. For example, make “Full service” with labour, oil and a filter.')}</div>`;
  },
  async reorder() {
    const [list, suppliers] = await Promise.all([api('reorder'), api('suppliers')]);
    rows = list;
    const usual = list.find(p => p.supplier_id && p.suggested)?.supplier_id || '';
    setTimeout(() => $('#orderFrom')?.dispatchEvent(new Event('change', { bubbles: true })));
    return !list.length ? `<div class="panel"><div class="empty">No parts are running low.</div></div>` : `<div class="toolbar"><label class="row">Buy from <select id="orderFrom" class="search"><option value="">Choose a supplier</option>${suppliers.map(s => `<option value="${s.id}" ${s.id === usual ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>${suppliers.length ? '' : link('Add a supplier first', '#/suppliers')}${btn('Make purchase', 'reorder', {}, 'primary')}</div><p class="muted">The suggested amount brings each part up to twice its low level, less what is already on order.</p><div class="panel">${table(['Order', 'Part', '#In stock', '#Low level', '#On order', '#Last cost', 'Usual supplier', '#Quantity'], list.map(p => [`<input type="checkbox" class="pick" data-id="${p.id}" aria-label="Order ${esc(p.name)}">`, `<b>${esc(p.name)}</b><div class="muted">${esc(p.sku || '')}</div>`, `${p.stock} ${esc(p.unit || '')}`, p.min_stock, p.on_order || '—', money(p.cost), esc(suppliers.find(s => s.id === p.supplier_id)?.name || p.supplier || '—'), `<input type="number" class="search qty" min="0" step="any" id="q${p.id}" value="${p.suggested || ''}" aria-label="Quantity of ${esc(p.name)}">`]), '')}</div>`;
  },
  services: () => listPage('services'), inventory: () => listPage('inventory'), staff: () => listPage('staff'), suppliers: () => listPage('suppliers'), expenses: () => listPage('expenses'), inspections: () => listPage('inspections'), warranties: () => listPage('warranties'), bookings: () => listPage('bookings'),
  async vehicles(id) {
    if (!id) return listPage('vehicles');
    const { vehicle: v, jobs, warranties } = await api(`vehicles/${id}/history`);
    rows = [v];
    return `<div class="toolbar">${link('All vehicles', '#/vehicles')}${manages() ? btn('New job for this vehicle', 'newJob', { vehicle: v.id }, 'primary') : ''}${manages() ? btn('Edit vehicle', 'edit', { t: 'vehicles', id: v.id }, 'outline') : ''}</div>
      ${panel(`${v.registration} ${v.make_model || ''}`, facts([office() && ['Customer', esc(v.customer_name || '—')], office() && ['Mobile', esc(v.phone || '—')], ['Fuel', esc(v.fuel || '—')], ['Odometer', Number(v.odometer || 0).toLocaleString('en-IN') + ' km'], ['Next service', day(v.next_service_date) + (v.next_service_km ? ` or ${v.next_service_km.toLocaleString('en-IN')} km` : '')], ['Insurance expires', day(v.insurance_expiry)], ['PUC expires', day(v.puc_expiry)]]))}
      ${panel('Service history', table(['Date', 'Job', '#Km', 'Request and work done', 'Status', ...(office() ? ['#Total'] : [])], jobs.map(j => [day(j.date), link(j.job_no, '#/jobs/' + j.id), j.odometer ? j.odometer.toLocaleString('en-IN') : '—', `<div class="wrap"><b>${esc(j.complaint)}</b>${j.diagnosis ? `<div class="muted">${esc(j.diagnosis)}</div>` : ''}${j.lines.map(l => `<div>${esc(l.description)}${l.qty !== 1 ? ' × ' + l.qty : ''}</div>`).join('')}</div>`, pill(j.work_status), ...(office() ? [money(j.total)] : [])]), 'No jobs for this vehicle yet.'))}
      ${warranties.length ? panel('Warranties', table(['Covered', 'Ends', 'Status'], warranties.map(w => [esc(w.item), day(w.warranty_end), pill(w.status)]), '')) : ''}`;
  },
  async invoices() {
    rows = await api('invoices');
    return `<div class="toolbar">${searchBox}${btn('Export to Excel', 'export', { name: 'invoices' }, 'outline')}</div><p class="muted">Make an invoice from the job’s own page.</p><div class="panel">${table(['Invoice', 'Date', 'Customer', 'Job', '#Total', '#Paid', '#Left', 'Status', ''], rows.map(i => [`<b>${esc(i.invoice_no)}</b>${i.credit_note_no ? `<div class="muted">${esc(i.credit_note_no)}</div>` : ''}`, day(i.date), `${esc(i.customer_name || '—')}<div class="muted">${esc(i.registration || '')}</div>`, link(i.job_no || 'Job', '#/jobs/' + i.job_id), money(i.total), money(i.paid), money(i.balance), pill(i.status), `${printLink('invoice', i.id, 'Print')} ${i.credit_note_no ? printLink('credit', i.id, 'Credit note') : ''} ${i.balance > 0 ? btn('Take payment', 'pay', { id: i.job_id, left: i.balance }) : ''}`]), 'No invoices yet. Open a job and choose “Make invoice”.')}</div>`;
  },
  async payments() {
    rows = await api('payments');
    return `<div class="toolbar">${searchBox}${btn('Export to Excel', 'export', { name: 'payments' }, 'outline')}</div><p class="muted">Take payments from the job or the invoice.</p><div class="panel">${paymentTable(rows, true)}</div>`;
  },
  async purchases(id) {
    if (id) return purchasePage(id);
    rows = await api('purchases');
    return `<div class="toolbar">${searchBox}${btn('Export to Excel', 'export', { name: 'purchases' }, 'outline')}${btn('New purchase', 'purchase', {}, 'primary')}</div><div class="panel">${table(['Purchase', 'Date', 'Supplier', 'Bill no.', '#Total', '#Left to pay', 'Status', ''], rows.map(p => [link(p.purchase_no, '#/purchases/' + p.id), day(p.date), esc(p.supplier_name || '—'), esc(p.invoice_ref || '—'), money(p.total), money(p.balance), pill(p.received_at ? 'Received stock' : p.status), link('Open', '#/purchases/' + p.id)]), 'No purchases yet. Use “New purchase” when you buy parts.')}</div>`;
  },
  async stock_movements() {
    rows = await api('stock_movements');
    return `<div class="toolbar">${searchBox}${btn('Export to Excel', 'export', { name: 'stock' }, 'outline')}</div><div class="panel">${table(['Date', 'Part', 'What happened', '#Change', '#Cost each', 'For', 'Notes'], rows.map(m => [day(m.date), `<b>${esc(m.item_name || '—')}</b>`, esc(m.movement_type), `${m.qty > 0 ? '+' : ''}${m.qty} ${esc(m.unit || '')}`, money(m.unit_cost), esc(m.reference || '—'), esc(m.notes || '')]), 'Stock changes will show here.')}</div>`;
  },
  async shifts() {
    const d = await api('shifts');
    rows = d.rows;
    const mine = d.linked ? panel('My attendance', `<div class="row"><p>${d.open ? `You checked in at <b>${esc(d.open.check_in)}</b>.` : 'You are not checked in.'}</p>${d.open ? btn('Check out', 'checkOut', {}, 'primary') : btn('Check in', 'checkIn', {}, 'primary')}</div>`) : !office() ? '<div class="notice">Your login isn’t linked to a staff record yet, so you can’t check in. Ask the owner to link it under Staff logins.</div>' : '';
    return `${mine}<div class="toolbar">${searchBox}${office() ? btn('Export to Excel', 'export', { name: 'attendance' }, 'outline') : ''}${manages() ? btn('Add attendance', 'shift', {}, 'primary') : ''}</div><div class="panel">${table(['Date', 'Name', 'In', 'Out', '#Hours', 'Notes', ''], rows.map(h => [day(h.date), `<b>${esc(h.staff_name || '—')}</b>`, esc(h.check_in || '—'), esc(h.check_out || '—'), h.check_out ? h.hours : '—', esc(h.notes || ''), (manages() ? btn('Edit', 'shift', { id: h.id }) : '') + (can('owner') ? ' ' + btn('Delete', 'remove', { t: 'shifts', id: h.id }) : '')]), 'No attendance yet.')}</div>`;
  },
  async salaries(month) {
    month = /^\d{4}-\d\d$/.test(month || '') ? month : isoDay().slice(0, 7);
    rows = (await api('salaries?month=' + month)).map(s => ({ ...s, month }));
    return `<div class="toolbar"><label class="row">Month <input class="search" type="month" id="month" value="${month}" max="${isoDay().slice(0, 7)}"></label></div><p class="muted">Commission is worked out on labour invoiced in the month, before GST, for jobs assigned to each person.</p><div class="panel">${table(['Name', 'Pay', '#Days', '#Jobs', '#Labour billed', '#Basic', '#Commission', '#Total', ''], rows.map(s => [`<b>${esc(s.name)}</b><div class="muted">${esc(s.role || '')}</div>`, `${money(s.rate)} ${esc((s.pay_type || '').toLowerCase())}`, s.days, s.jobs, money(s.labour), money(s.paid ? s.paid.base : s.base), money(s.paid ? s.paid.commission : s.commission), `<b>${money(s.paid ? s.paid.net : s.base + s.commission)}</b>`, s.paid ? `${pill('Paid')} ${day(s.paid.date)} ${can('owner') ? btn('Undo', 'undoSalary', { id: s.paid.id }) : ''}` : btn('Pay salary', 'salary', { id: s.id })]), 'Add your staff first, under Staff.')}</div>`;
  },
  async reminders() {
    rows = await api('reminders');
    const text = r => { const v = `${r.registration || ''}${r.make_model ? ' (' + r.make_model + ')' : ''}`, hi = `Hello ${r.customer_name || ''}, this is Black Gold Mechanic Works. `; return hi + (r.kind === 'Payment' ? `${money(r.balance)} is still to be paid on invoice ${r.invoice_no} for ${v.trim() || 'your purchase'}.` : r.kind === 'Service' ? `Your vehicle ${v} is due for service${r.due ? ' on ' + day(r.due) : ` at ${r.km} km`}. Reply to book a time.` : `The ${r.kind === 'PUC' ? 'PUC certificate' : 'insurance'} for ${v} ${r.due < isoDay() ? 'expired' : 'expires'} on ${day(r.due)}. Please renew it in time.`); };
    return `<div class="notice">Pressing WhatsApp opens a ready-written message. You press send. Messages do not go out by themselves.</div><div class="toolbar">${searchBox}</div><div class="panel">${table(['For', 'Customer', 'Vehicle', 'Due', 'Last reminded', ''], rows.map((r, n) => [`<b>${esc(r.kind)}</b>${r.balance ? `<div class="muted">${money(r.balance)}, ${esc(r.invoice_no)}</div>` : ''}`, `${esc(r.customer_name || '—')}<div class="muted">${esc(r.phone || 'No number')}</div>`, esc(r.registration || '—'), r.due ? `${day(r.due)} ${r.kind === 'Payment' ? '' : pill(r.due < isoDay() ? 'Overdue' : 'Due soon')}` : `at ${r.km} km`, r.at ? `${day(r.at)}<div class="muted">${esc(r.user_name)}</div>` : 'Not yet', r.phone ? `<span class="row">${waLink('WhatsApp', r.phone, text(r), `data-do="reminded" data-n="${n}"`)}<a class="outline" data-do="reminded" data-n="${n}" href="sms:+91${esc(r.phone)}?body=${encodeURIComponent(text(r))}">SMS</a></span>` : '']), 'Nothing is due in the next 30 days. Set service, insurance and PUC dates on each vehicle.')}</div>`;
  },
  async reports(from, to) {
    const now = new Date(), y = now.getFullYear(), m = now.getMonth();
    from ||= isoDay(new Date(y, m, 1)); to ||= isoDay();
    const r = await api(`reports?from=${from}&to=${to}`), fy = m >= 3 ? y : y - 1;
    rows = r;
    const range = (label, a, b) => `<a class="outline" href="#/reports/${a}/${b}">${label}</a>`, line = (l, n, cls = '') => `<tr class="${cls}"><td>${esc(l)}</td><td class="num">${money(n)}</td></tr>`;
    return `<div class="toolbar"><form id="range" class="row"><input class="search" type="date" name="from" value="${esc(from)}" aria-label="From"><span>to</span><input class="search" type="date" name="to" value="${esc(to)}" aria-label="To"><button class="outline">Show</button></form>${range('This month', isoDay(new Date(y, m, 1)), isoDay())}${range('Last month', isoDay(new Date(y, m - 1, 1)), isoDay(new Date(y, m, 0)))}${range('This financial year', `${fy}-04-01`, isoDay())}</div>
      <div class="stats">${stat('Sales before GST', money(r.sales), `${r.invoice_count} invoices, ${r.credit_note_count} cancelled`)}${stat(r.net_profit < 0 ? 'Loss' : 'Profit', money(r.net_profit), 'After costs and expenses')}${stat('Customers owe now', money(r.now.receivables), 'All unpaid invoices')}${stat('You owe suppliers now', money(r.now.payables), `Stock worth ${money(r.now.stock_value)}`)}</div>
      <div class="content-grid">${panel('Profit and loss', `<table><tbody>${line('Sales before GST', r.sales)}${r.rounding ? line('Rounding', r.rounding) : ''}${line('Cost of parts used', -r.cogs)}${line('Gross profit', r.gross_profit, 'sum')}${r.expenses.map(e => line(e.category || 'Other', -e.amount)).join('')}${r.other_purchases ? line('Non-stock purchases', -r.other_purchases) : ''}${r.stock_loss ? line('Stock corrections', -r.stock_loss) : ''}${line(r.net_profit < 0 ? 'Loss' : 'Net profit', r.net_profit, 'sum')}</tbody></table>`)}
      ${panel('Money collected', table(['Paid by', '#Amount'], r.collections.map(c => [esc(c.mode), money(c.amount)]), 'No payments in these dates.'))}</div>
      ${panel('Profit on each job', table(['Job', 'Customer', 'Vehicle', '#Sales', '#Parts cost', '#Profit'], r.jobs.map(j => [link(j.job_no || 'Job', '#/jobs/' + j.job_id), esc(j.customer || '—'), esc(j.registration || '—'), money(j.taxable), money(j.cost), `<b>${money(j.profit)}</b>`]), 'No jobs were invoiced in these dates.'), btn('Export to Excel', 'exportReport', { part: 'jobs' }, 'outline'))}
      ${r.scheme === 'regular' || r.gst.documents.length ? panel('GST by rate', table(['Rate', '#Before GST', '#CGST', '#SGST', '#IGST'], r.gst.by_rate.map(g => [g.gst_rate + '%', money(g.taxable), money(g.cgst), money(g.sgst), money(g.igst)]), 'No GST in these dates.') + `<p class="muted">GST on purchases received in these dates: ${money(r.gst.on_purchases)}</p>`, btn('Export GST invoices', 'exportReport', { part: 'documents' }, 'outline')) + panel('GST by HSN/SAC', table(['Code', 'Rate', '#Quantity', '#Before GST', '#CGST', '#SGST', '#IGST'], r.gst.by_hsn.map(g => [esc(g.hsn), g.gst_rate + '%', g.qty, money(g.taxable), money(g.cgst), money(g.sgst), money(g.igst)]), 'No GST in these dates.'), btn('Export to Excel', 'exportReport', { part: 'by_hsn' }, 'outline')) : '<div class="notice">GST reports appear after the owner adds the GSTIN in Settings.</div>'}
      <p class="muted">These figures come only from what is entered here. Have your accountant check them before filing.</p>`;
  },
  async users() {
    rows = await api('users');
    return `<div class="toolbar">${btn('Add login', 'user', {}, 'primary')}</div><div class="panel">${table(['Name', 'Username', 'Role', 'Staff record', 'Status', ''], rows.map(u => [`<b>${esc(u.full_name)}</b>`, esc(u.username), esc(u.role), esc(u.staff_name || 'Not linked'), pill(u.active ? 'Active' : 'Disabled') + (u.must_change ? ' <span class="muted">Starter password</span>' : ''), `${btn('Edit', 'user', { id: u.id })} ${btn('New password', 'resetPassword', { id: u.id })} ${u.id === me.id ? '' : btn(u.active ? 'Switch off' : 'Switch on', 'toggleUser', { id: u.id, on: u.active ? 0 : 1 })}`]), '')}</div><p class="muted">Link a mechanic’s login to their staff record so they can check in and see their own jobs.</p>`;
  },
  async activity() {
    rows = await api('activity');
    return `<div class="toolbar">${searchBox}${btn('Export to Excel', 'export', { name: 'activity' }, 'outline')}</div><p class="muted">The latest 500 actions. Nobody can edit or delete this list from the app.</p><div class="panel">${table(['When', 'Who', 'What', 'Where', 'Details'], rows.map(a => [esc(a.created_at), `<b>${esc(a.user_name)}</b><div class="muted">${esc(a.role)}</div>`, esc(a.action), esc(`${a.resource.replace(/_/g, ' ')}${a.record_id ? ' #' + a.record_id : ''}`), `<div class="wrap">${esc(a.details)}</div>`]), 'No activity yet.')}</div>`;
  },
  async settings() {
    const [s, files] = await Promise.all([api('settings'), api('backups')]);
    rows = [s];
    return `${panel('Business details', `<p class="muted">These print on every invoice and estimate.</p>${facts([['Business name', esc(s.business_name || 'Not set')], ['Address', esc(s.address || 'Not set')], ['Phone', esc(s.phone || 'Not set')], ['GSTIN', s.gstin ? `${esc(s.gstin)} (${s.scheme === 'composition' ? 'composition' : 'regular'})` : 'Not set, so no GST is added'], ['Invoice numbers', esc((s.invoice_prefix || 'BG') + '/26-27/0001')], ['Usual SAC code', esc(s.default_sac || 'Not set')], ['UPI ID', s.upi_id ? esc(s.upi_id) : 'Not set, so invoices have no payment QR']])}`, btn('Edit details', 'settings', {}, 'primary'))}
      ${panel('Website and bookings', `<p class="muted">Anyone can see these on your website. Empty ones stay hidden.</p>${facts([['Phone', esc(s.site_phone || 'Not set')], ['WhatsApp', esc(s.site_whatsapp || 'Not set')], ['Address', esc(s.site_address || 'Not set')], ['Opening hours', esc(s.site_hours || 'Not set')], ['Google Maps link', s.site_map ? 'Set' : 'Not set'], ['Bookings per day', esc(s.bookings_per_day || 'No limit')]])}`, `<a class="outline" href="/website" target="_blank">Open website</a>` + btn('Edit website details', 'siteSettings', {}, 'primary'))}
      ${panel('Backups', `<p class="muted">A copy is saved every day while the system is running, and the last 30 are kept in the “backups” folder. Download one now and then and keep it on a different device.</p>${table(['Saved', '#Size', ''], files.map(b => [esc(b.at), Math.ceil(b.size / 1024) + ' KB', btn('Download', 'getBackup', { name: b.name })]), 'No backups yet.')}`, btn('Back up now', 'backup', {}, 'primary'))}
      ${panel('Messages and online payment', table(['Service', 'How it works now', 'To make it automatic'], [['WhatsApp', 'Opens a ready-written message; you press send', 'Needs a WhatsApp Business API account'], ['SMS', 'Opens the message on a phone; you press send', 'Needs an SMS provider account'], ['UPI', s.upi_id ? 'QR code on unpaid invoices; you record the payment' : 'Add your UPI ID above to print a QR code', 'Needs a payment gateway account, such as Razorpay']], ''))}`;
  }
};
const printLink = (type, id, label, cls = 'link') => `<a class="${cls}" target="_blank" href="/print?type=${type}&id=${id}">${esc(label)}</a>`;
const isOpenJob = j => !['Delivered', 'Cancelled'].includes(j.work_status);
const jobTable = list => table(['Job', ...(office() ? ['Customer'] : []), 'Vehicle', 'Promised', 'Mechanic', 'Status', ...(office() ? ['#Total', 'Payment'] : [])], list.map(j => [link(j.job_no, '#/jobs/' + j.id) + (['High', 'Urgent'].includes(j.priority) ? ' ' + pill(j.priority) : ''), ...(office() ? [`<b>${esc(j.customer_name || '—')}</b>`] : []), `${esc(j.registration || '—')}<div class="muted">${esc(j.make_model || '')}</div>`, `${day(j.promised_date)}${isOpenJob(j) && j.promised_date && j.promised_date < isoDay() ? ' ' + pill('Overdue') : ''}`, esc(j.staff_name || 'Not assigned'), pill(j.work_status), ...(office() ? [money(j.total), j.invoice_status ? pill(j.invoice_status) : '<span class="muted">Not invoiced</span>'] : [])]), 'No jobs to show.');
const paymentTable = (list, withJob) => table(['Date', ...(withJob ? ['Job', 'Customer'] : []), 'Type', '#Amount', 'Paid by', 'Reference', 'Entered by', ''], list.map(p => [day(p.date), ...(withJob ? [link(p.job_no || 'Job', '#/jobs/' + p.job_id), esc(p.customer_name || '—')] : []), esc(p.kind), p.voided ? `<s>${money(p.amount)}</s>` : `<b>${money(p.amount)}</b>`, esc(p.mode), esc(p.reference || '—'), esc(p.user_name || '—'), p.voided ? `<span class="muted">Removed: ${esc(p.void_reason)}</span>` : manages() ? btn('Remove', 'voidPay', { id: p.id }) : '']), 'No payments yet.');

/* ---------- job page ---------- */
let current = null;
async function jobPage(id) {
  const d = current = await api('jobs/' + id), j = d.job, open = !d.locked, inv = d.invoices?.find(i => i.status !== 'Cancelled'), left = Math.round((j.total - j.paid) * 100) / 100, worker = office() ? manages() : true;
  if (j.kind === 'Counter') return counterPage(d, inv, left);
  const estimateText = () => `Hello ${j.customer_name}, here is the estimate for ${j.registration} (${j.job_no}) from Black Gold Mechanic Works:\n${d.lines.map(l => `- ${l.description}${l.qty !== 1 ? ' x ' + l.qty : ''}: ${money(l.amount)}`).join('\n')}\nTotal${j.tax ? ' with GST' : ''}: ${money(j.total)}\nPlease reply APPROVED to start the work.${portalLink() ? `\nYou can also check it here: ${portalLink()}` : ''}`;
  const statuses = ['Received', 'Inspection', 'Estimate pending', 'Approval pending', 'In progress', 'Quality check', 'Ready for delivery', ...(manages() ? ['Delivered', 'Cancelled'] : [])];
  const lineRows = d.lines.map(l => [`<div class="wrap"><b>${esc(l.description)}</b><div class="muted">${esc(l.line_type)}${l.hsn ? ', ' + esc(l.hsn) : ''}</div></div>`, l.qty, ...(office() ? [l.rate ? money(l.rate) : '<span class="pill red">No price</span>', l.gst_rate + '%', money(l.amount)] : []), open ? `${manages() ? btn('Edit', 'line', { id: l.id }) : ''} ${manages() || l.mine ? btn('Remove', 'removeLine', { id: l.id }) : ''}` : '']);
  return `<div class="toolbar">${link('All jobs', '#/jobs')}${worker ? `<label class="row">Status <select id="jobStatus" class="search">${statuses.concat(statuses.includes(j.work_status) ? [] : j.work_status).map(s => `<option ${s === j.work_status ? 'selected' : ''}>${s}</option>`).join('')}</select></label>` : pill(j.work_status)}${!office() && !j.assigned_to ? btn('Take this job', 'claim', {}, 'primary') : ''}${worker ? btn('Edit details', 'jobEdit', {}, 'outline') : ''}${office() ? printLink('jobcard', j.id, 'Print job card', 'outline') : ''}</div>
    ${panel(`${j.job_no}, ${j.registration || 'no vehicle'}`, facts([office() && ['Customer', `<b>${esc(j.customer_name || '—')}</b> ${esc(j.phone || '')}`], ['Vehicle', `<a href="#/vehicles/${j.vehicle_id}">${esc(j.make_model || j.registration || '—')}</a>`], ['Received', day(j.date)], ['Promised', day(j.promised_date)], ['Odometer', j.odometer ? j.odometer.toLocaleString('en-IN') + ' km' : '—'], ['Fuel', esc(j.fuel_level || '—')], ['Mechanic', esc(j.staff_name || 'Not assigned')], ['Priority', esc(j.priority || 'Normal')], ['Request', `<span class="wrap">${esc(j.complaint || '—')}</span>`], ['Diagnosis', `<span class="wrap">${esc(j.diagnosis || '—')}</span>`], j.notes && ['Internal notes', `<span class="wrap">${esc(j.notes)}</span>`]]))}
    ${panel('Work and parts', (d.locked ? `<p class="muted">${esc(d.locked)}</p>` : '') + table(['Item', '#Qty', ...(office() ? ['#Price', '#GST', '#Amount'] : []), ''], lineRows, 'Nothing added yet.') + (office() ? `<table class="totals"><tbody><tr><td>Subtotal</td><td class="num">${money(j.labour + j.parts)}</td></tr><tr><td>Discount ${open && manages() ? btn('Change', 'discount') : ''}</td><td class="num">${money(-j.discount)}</td></tr>${j.tax ? `<tr><td>GST</td><td class="num">${money(j.tax)}</td></tr>` : ''}<tr class="sum"><td>Total</td><td class="num">${money(j.total)}</td></tr><tr><td>Paid</td><td class="num">${money(j.paid)}</td></tr><tr class="sum"><td>${left < 0 ? 'Paid extra' : 'Left to pay'}</td><td class="num">${money(Math.abs(left))}</td></tr></tbody></table>` : ''), open && worker ? btn('Add part', 'addPart', {}, 'outline') + btn('Add service', 'addService', {}, 'outline') + btn('Add package', 'addPackage', {}, 'outline') + btn('Add labour', 'addLabour', {}, 'outline') : '')}
    ${office() ? `<div class="content-grid">${panel('Estimate approval', `<p>${pill(j.approval_status)}${j.approval_status === 'Re-approval needed' ? ` The customer approved ${money(j.approved_total)}, but the total is now ${money(j.total)}.` : ''}</p><div class="row">${open && manages() && d.lines.length ? (j.approval_status === 'Approved' ? '' : btn('Mark estimate as sent', 'sendEstimate', {}, 'outline')) + btn('Record answer', 'approval', {}, j.approval_status === 'Approved' ? 'outline' : 'primary') : ''}${d.lines.length ? printLink('estimate', j.id, 'Print estimate', 'outline') + waLink('WhatsApp estimate', j.phone, estimateText()) : ''}</div>${d.approvals.map(a => `<p class="muted">${esc(a.at)}: ${esc(a.decision)} by ${esc(a.by_name)} (${esc(a.method)}), ${money(a.total)}${a.note ? '. ' + esc(a.note) : ''}. Entered by ${esc(a.user_name)}.</p>`).join('')}`)}
      ${panel('Invoice', `${d.invoices.map(i => `<p><b>${esc(i.invoice_no)}</b> ${pill(i.status)} ${money(i.total)}${i.credit_note_no ? `<br><span class="muted">Credit note ${esc(i.credit_note_no)}: ${esc(i.cancel_reason)}</span>` : ''}</p><div class="row">${printLink('invoice', i.id, 'Print', 'outline')}${i.credit_note_no ? printLink('credit', i.id, 'Print credit note', 'outline') : ''}${i.status !== 'Cancelled' ? waLink('WhatsApp', j.phone, `Hello ${j.customer_name}, invoice ${i.invoice_no} for ${j.registration} is ${money(i.total)}. ${i.total - i.paid > 0 ? money(i.total - i.paid) + ' is left to pay.' : 'It is fully paid. Thank you.'}`) + (manages() ? btn('Cancel invoice', 'cancelInvoice', { id: i.id }, 'outline') : '') : ''}</div>`).join('') || '<p class="muted">No invoice yet.</p>'}${!inv && j.work_status !== 'Cancelled' && d.lines.length ? btn('Make invoice', 'invoice', {}, 'primary') : ''}`)}</div>
      ${panel('Payments', paymentTable(d.payments), (j.work_status !== 'Cancelled' && (!inv || left > 0) ? btn(inv ? 'Take payment' : 'Take advance', 'pay', { id: j.id, left: inv ? left : '' }, 'primary') : '') + (j.paid > 0 ? btn('Refund', 'refund', { id: j.id, left: j.paid }, 'outline') : ''))}` : ''}
    ${panel('Photos', `<div class="photos">${d.photos.map(p => `<figure><img data-photo="${p.id}" alt="${esc(p.stage + ' photo ' + (p.caption || ''))}"><figcaption>${pill(p.stage)} ${esc(p.caption || '')} ${manages() || p.user_id === me.id ? btn('Delete', 'removePhoto', { id: p.id }) : ''}</figcaption></figure>`).join('') || '<p class="muted">No photos yet. Take some before the work starts and after it is done.</p>'}</div>`, worker ? btn('Add photos', 'photo', {}, 'outline') : '')}
    ${panel('Inspection', table(['Checked', 'Condition', 'Notes'], d.inspections.map(i => [`<b>${esc(i.item)}</b>`, pill(i.condition), esc(i.notes || '')]), 'Nothing checked yet.'), btn('Add check', 'jobAdd', { t: 'inspections' }, 'outline') + (manages() ? btn('Add warranty', 'jobAdd', { t: 'warranties' }, 'outline') : ''))}`;
}
function counterPage(d, inv, left) {
  const j = d.job;
  return `<div class="toolbar">${link('All counter sales', '#/counter')}${j.customer_id ? link('Customer page', '#/customers/' + j.customer_id) : ''}${btn('New sale', 'counterSale', {}, 'primary')}</div>
    ${panel(`Counter sale ${j.job_no}`, facts([['Customer', `<b>${esc(j.customer_name)}</b> ${esc(j.phone || '')}`], ['Date', day(j.date)]]) + table(['Item', '#Qty', '#Price', '#GST', '#Amount'], d.lines.map(l => [`<b>${esc(l.description)}</b>`, l.qty, money(l.rate), l.gst_rate + '%', money(l.amount)]), '') + `<table class="totals"><tbody><tr><td>Subtotal</td><td class="num">${money(j.labour + j.parts)}</td></tr><tr><td>Discount</td><td class="num">${money(-j.discount)}</td></tr>${j.tax ? `<tr><td>GST</td><td class="num">${money(j.tax)}</td></tr>` : ''}<tr class="sum"><td>Total</td><td class="num">${money(j.total)}</td></tr><tr><td>Paid</td><td class="num">${money(j.paid)}</td></tr></tbody></table>`)}
    ${panel('Invoice', d.invoices.map(i => `<p><b>${esc(i.invoice_no)}</b> ${pill(i.status)} ${money(i.total)}${i.credit_note_no ? `<br><span class="muted">Credit note ${esc(i.credit_note_no)}: ${esc(i.cancel_reason)}</span>` : ''}</p><div class="row">${printLink('invoice', i.id, 'Print', 'outline')}${i.credit_note_no ? printLink('credit', i.id, 'Print credit note', 'outline') : manages() ? btn('Cancel sale', 'cancelSale', { id: i.id }, 'outline') : ''}</div>`).join(''))}
    ${panel('Payments', paymentTable(d.payments), (inv && left > 0 ? btn('Take payment', 'pay', { id: j.id, left }, 'primary') : '') + (!inv && j.paid > 0 ? btn('Refund', 'refund', { id: j.id, left: j.paid }, 'primary') : ''))}`;
}
async function purchasePage(id) {
  const d = current = await api('purchases/' + id), p = d.purchase, open = !p.received_at;
  return `<div class="toolbar">${link('All purchases', '#/purchases')}${open ? btn('Edit details', 'purchase', { id }, 'outline') : ''}${open && can('owner') ? btn('Delete', 'remove', { t: 'purchases', id }, 'outline') : ''}${open && d.lines.length ? btn('Receive stock', 'receive', { id }, 'primary') : ''}${open && d.lines.length ? waLink('Send order on WhatsApp', p.supplier_phone, `Hello ${p.supplier_name}, this is Black Gold Mechanic Works. Please send us:\n${d.lines.map(l => `- ${l.item_name || l.description}: ${l.qty} ${l.unit || ''}`).join('\n')}\nOur order number is ${p.purchase_no}.`) : ''}${!open && manages() ? btn('Undo receiving', 'unreceive', { id }, 'outline') : ''}</div>
    ${panel(p.purchase_no, facts([['Supplier', `<b>${esc(p.supplier_name || '—')}</b>`], ['Date', day(p.date)], ['Bill number', esc(p.invoice_ref || '—')], ['Status', pill(p.received_at ? 'Received stock' : p.status)], p.received_at && ['Received on', day(p.received_at)], p.notes && ['Notes', esc(p.notes)]]))}
    ${panel('Items', table(['Item', '#Qty', '#Cost each', '#GST', '#Amount', ''], d.lines.map(l => [`<b>${esc(l.item_name || l.description)}</b>${l.inventory_id ? '' : '<div class="muted">Not kept in stock</div>'}`, `${l.qty} ${esc(l.unit || '')}`, money(l.cost), `${l.gst_rate || 0}%`, money(l.amount), open ? btn('Remove', 'removePurchaseLine', { id: l.id }) : '']), 'Add the items on the supplier’s bill.') + `<table class="totals"><tbody><tr><td>Subtotal</td><td class="num">${money(p.subtotal)}</td></tr><tr><td>GST</td><td class="num">${money(p.tax)}</td></tr><tr class="sum"><td>Total</td><td class="num">${money(p.total)}</td></tr><tr><td>Paid</td><td class="num">${money(p.paid)}</td></tr><tr class="sum"><td>Left to pay</td><td class="num">${money(p.balance)}</td></tr></tbody></table>`, open ? btn('Add item', 'purchaseLine', {}, 'outline') : '')}
    ${panel('Payments to supplier', table(['Date', '#Amount', 'Paid by', 'Reference', ''], d.payments.map(x => [day(x.date), money(x.amount), esc(x.mode || '—'), esc(x.reference || '—'), manages() ? btn('Remove', 'removeSupplierPay', { id: x.id }) : '']), 'No payments yet.'), p.balance > 0 ? btn('Record payment', 'payPurchase', { id, left: p.balance }, 'outline') : '')}`;
}

/* ---------- actions (data-do="name") ---------- */
const done = text => { toast(text); refresh(); };
const payFields = left => [F('amount', 'Amount (₹)', 'money', { required: true, value: left || '' }), F('mode', 'Paid by', 'select', { options: MODES, required: true, value: 'Cash' }), F('date', 'Date', 'date', { value: isoDay(), max: isoDay(), required: true }), F('reference', 'Reference', 'text', { hint: 'UPI or cheque number' })];
const find = id => rows.find(r => r.id === Number(id));
const lineForm = (title, fields, fixed, ready) => form(title, fields, { button: 'Add', ready, save: async d => { await send(`jobs/${current.job.id}/lines`, 'POST', { ...d, ...fixed }); done('Added'); } });
const priceFields = [F('rate', 'Price before GST (₹)', 'money', { hint: 'Leave empty to use the listed price' })];
const actions = {
  menu() { const on = $('#sidebar').classList.toggle('open'); $('.menu-button').setAttribute('aria-expanded', on); },
  async logout() { await api('auth/logout', 'POST').catch(() => {}); signedOut(''); },
  password() { form('Change your password', [F('currentPassword', 'Current password', 'password', { required: true, full: true, auto: 'current-password' }), F('newPassword', 'New password', 'password', { required: true, hint: 'At least 10 characters', auto: 'new-password' }), F('again', 'New password again', 'password', { required: true, auto: 'new-password' })], { button: 'Change password', save: async d => { if (d.newPassword !== d.again) throw Error('The two new passwords are different'); await api('auth/change-password', 'POST', { currentPassword: d.currentPassword, newPassword: d.newPassword }); me.must_change = false; banner(); toast('Password changed. Other devices are signed out.'); } }); },
  add: b => editRecord(b.t), edit: b => editRecord(b.t, find(b.id)),
  async remove(b) { if (!await ask('Delete this record? It can’t be brought back.', 'Delete', true)) return; await send(`${b.t}/${b.id}`, 'DELETE'); toast('Deleted'); if (location.hash.split('/').length > 2) location.hash = '#/' + b.t; else refresh(); },
  export: b => csv(b.name, rows), exportReport: b => csv('report-' + b.part, b.part === 'jobs' ? rows.jobs : rows.gst[b.part]),
  async newJob(b) {
    const [vehicles, staff] = await Promise.all([api('vehicles'), api('staff')]);
    form('New job', [F('vehicle_id', 'Vehicle', 'select', { full: true, empty: 'New vehicle or customer', value: b.vehicle || '', options: vehicles.map(v => [v.id, `${v.registration}, ${v.make_model || ''} (${v.customer_name || 'no customer'})`]) }), F('customer_name', 'Customer name', 'text', { required: true }), F('phone', 'Mobile number', 'tel'), F('registration', 'Registration number', 'text', { required: true }), F('make_model', 'Make and model'), F('complaint', 'What does the customer want?', 'textarea', { required: true }), F('odometer', 'Odometer (km)', 'number'), F('fuel_level', 'Fuel level', 'select', { options: ['Empty', '1/4', '1/2', '3/4', 'Full'] }), F('promised_date', 'Promised date', 'date'), F('assigned_to', 'Mechanic', 'select', { empty: 'Not assigned', options: staff.filter(s => s.active).map(s => [s.id, s.name]) }), F('priority', 'Priority', 'select', { options: ['Normal', 'High', 'Urgent'], value: 'Normal', required: true })], { button: 'Create job', ready: el => { const flip = () => ['customer_name', 'phone', 'registration', 'make_model'].forEach(k => showField(el, k, !el.elements.vehicle_id.value)); el.elements.vehicle_id.onchange = flip; flip(); }, save: async d => { const j = await send('jobs', 'POST', d); toast(`${j.job_no} created`); location.hash = '#/jobs/' + j.id; } });
  },
  async jobEdit() {
    const j = current.job, base = [F('odometer', 'Odometer (km)', 'number'), F('diagnosis', 'Diagnosis', 'textarea'), F('notes', 'Internal notes', 'textarea', { hint: 'Customers never see these' })];
    const fields = manages() ? [F('promised_date', 'Promised date', 'date'), F('assigned_to', 'Mechanic', 'select', { empty: 'Not assigned', options: (await api('staff')).filter(s => s.active || String(s.id) === j.assigned_to).map(s => [s.id, s.name]) }), F('priority', 'Priority', 'select', { options: ['Normal', 'High', 'Urgent'], required: true, value: 'Normal' }), F('fuel_level', 'Fuel level', 'select', { options: ['Empty', '1/4', '1/2', '3/4', 'Full'] }), F('complaint', 'Customer’s request', 'textarea', { required: true }), ...base] : base;
    form('Edit job', fields, { values: j, save: async d => { await send('jobs/' + j.id, 'PUT', d); done('Saved'); } });
  },
  async claim() { await send(`jobs/${current.job.id}/claim`); done('This job is now yours'); },
  async addPart() { const parts = await api('parts'); if (!parts.length && !manages()) return toast('No parts in the inventory yet', true); lineForm('Add part', [F('inventory_id', 'Part from stock', 'select', { full: true, empty: 'Not from stock', options: parts.map(p => [p.id, `${p.name}${p.sku ? ' ' + p.sku : ''} (${p.stock} ${p.unit || ''} left)`]) }), F('description', 'Part name', 'text', { required: true, full: true }), F('qty', 'Quantity', 'number', { required: true, value: 1 }), ...(manages() ? [...priceFields, gstField('Leave as it is for parts from stock'), F('hsn', 'HSN code')] : [])], { line_type: 'Part' }, el => { const flip = () => { const own = !el.elements.inventory_id.value; showField(el, 'description', own); if (el.elements.gst_rate) { showField(el, 'gst_rate', own); showField(el, 'hsn', own); } }; el.elements.inventory_id.onchange = flip; flip(); }); },
  async addService() { const s = (await api('services')).filter(x => x.active); lineForm('Add service', [F('service_id', 'Service', 'select', { required: true, full: true, options: s.map(x => [x.id, `${x.name}${office() ? ', ' + money(x.price) : ''}`]) }), F('qty', 'Quantity', 'number', { required: true, value: 1 }), ...(manages() ? priceFields : [])], { line_type: 'Service' }); },
  addLabour() { lineForm('Add labour', [F('description', 'Work done', 'text', { required: true, full: true }), F('qty', 'Quantity or hours', 'number', { required: true, value: 1 }), ...(manages() ? [F('rate', 'Price before GST (₹)', 'money', { required: true }), gstField(), F('hsn', 'SAC code', 'text', { hint: 'Empty uses the one in Settings' })] : [])], { line_type: 'Labour' }); },
  line(b) { const l = current.lines.find(x => x.id === Number(b.id)); form('Edit line', [F('description', 'Description', 'text', { required: true, full: true }), F('qty', 'Quantity', 'number', { required: true }), F('rate', 'Price before GST (₹)', 'money', { required: true }), gstField(), F('hsn', 'HSN/SAC code')], { values: l, save: async d => { await send(`jobs/${current.job.id}/lines/${l.id}`, 'PUT', d); done('Saved'); } }); },
  async removeLine(b) { const l = current.lines.find(x => x.id === Number(b.id)); if (!await ask(`Remove ${l.description}?${l.line_type === 'Part' ? ' A part taken from stock goes back into stock.' : ''}`, 'Remove', true)) return; await send(`jobs/${current.job.id}/lines/${l.id}`, 'DELETE'); done('Removed'); },
  discount() { form('Discount', [F('discount', 'Discount before GST (₹)', 'money', { full: true })], { values: { discount: current.job.discount || '' }, save: async d => { await send('jobs/' + current.job.id, 'PUT', { discount: d.discount || 0 }); done('Saved'); } }); },
  async sendEstimate() { await send(`jobs/${current.job.id}/send-estimate`); done('Marked as sent. The customer can also answer in the portal.'); },
  approval() { form('Record the customer’s answer', [F('decision', 'Answer', 'select', { options: ['Approved', 'Declined'], value: 'Approved', required: true }), F('by_name', 'Who answered?', 'text', { required: true, value: current.job.customer_name }), F('method', 'How?', 'select', { options: ['In person', 'Phone call', 'WhatsApp', 'SMS'], required: true }), F('note', 'Note')], { note: `Estimate total: ${money(current.job.total)}`, save: async d => { await send(`jobs/${current.job.id}/approval`, 'POST', d); done('Answer recorded'); } }); },
  async invoice() {
    const s = await api('settings'), make = async d => { const i = await send(`jobs/${current.job.id}/invoice`, 'POST', d); done(`Invoice ${i.invoice_no} made`); };
    if (s.scheme !== 'regular') { if (await ask(`Make an invoice for ${money(current.job.total)}?${s.gstin ? '' : ' No GST is added, because no GSTIN is set in Settings.'}`, 'Make invoice')) await make({}); return; }
    form('Make invoice', [F('place_of_supply', 'Place of supply', 'select', { full: true, required: true, value: current.place_of_supply, options: Object.entries(s.states).sort((a, b) => a[1].localeCompare(b[1])).map(([k, v]) => [k, `${v} (${k})`]), hint: 'Another state adds IGST instead of CGST and SGST. Ask your accountant if unsure.' })], { button: 'Make invoice', note: `Total now: ${money(current.job.total)}. The lines are locked after this.`, save: make });
  },
  async counterSale() {
    const [options, customers] = await Promise.all([itemOptions(), api('customers')]);
    form('New counter sale', [F('items', 'Items', 'items', { options }), F('customer_id', 'Customer', 'select', { full: true, empty: 'Walk-in or new customer', options: customers.map(c => [c.id, `${c.name}${c.phone ? ', ' + c.phone : ''}`]) }), F('buyer_name', 'Name', 'text', { hint: 'Optional' }), F('phone', 'Mobile number', 'tel', { hint: 'Needed only to pay later' }), F('discount', 'Discount before GST (₹)', 'money'), F('mode', 'Payment', 'select', { options: [...MODES, 'Pay later'], required: true, value: 'Cash' }), F('reference', 'Payment reference', 'text', { hint: 'UPI or cheque number' })], { button: 'Save sale', note: 'Leave a price empty to use the listed price. GST is added if it is set up.', ready: el => { const flip = () => ['buyer_name', 'phone'].forEach(k => showField(el, k, !el.elements.namedItem('customer_id').value)); el.elements.namedItem('customer_id').onchange = flip; flip(); }, save: async d => { const s = await send('counter-sales', 'POST', d); toast(`${s.invoice_no} saved, ${money(s.total)}`); if (location.hash === '#/jobs/' + s.id) refresh(); else location.hash = '#/jobs/' + s.id; } });
  },
  cancelSale(b) { form('Cancel sale', [F('reason', 'Why?', 'text', { required: true, full: true })], { button: 'Cancel sale', note: 'The parts go back into stock and a credit note is made. If the customer paid, use Refund next.', save: async d => { const r = await send(`invoices/${b.id}/cancel`, 'POST', d); done(`Cancelled with credit note ${r.credit_note_no}`); } }); },
  async addPackage() { const list = (await api('packages')).filter(p => p.active); if (!list.length) return toast('No packages yet. Add one under Service packages.', true); form('Add package', [F('package_id', 'Package', 'select', { required: true, full: true, options: list.map(p => [p.id, `${p.name}${office() ? ', ' + money(p.price) : ''}`]) })], { button: 'Add package', save: async d => { await send(`jobs/${current.job.id}/packages`, 'POST', d); done('Package added'); } }); },
  async package(b) { const options = await itemOptions(), p = b.id && find(b.id); form(p ? 'Edit package' : 'Add package', [F('name', 'Package name', 'text', { required: true, full: true }), F('items', 'What is in it', 'items', { options }), activeBox], { values: p ? { ...p, items: p.items.map(x => ({ item: x.inventory_id ? 'p' + x.inventory_id : 's' + x.service_id, qty: x.qty, rate: x.rate })) } : {}, note: 'Leave a price empty to always use the current listed price.', save: async d => { await send('packages' + (p ? '/' + p.id : ''), p ? 'PUT' : 'POST', d); done('Saved'); } }); },
  bookDay: b => editRecord('bookings', null, {}, { preferred_date: b.date }),
  async customerVehicle(b) { const f = (await lists.vehicles.fields()).filter(x => x.key !== 'customer_id'); form('Add vehicle', f, { save: async d => { await send('vehicles', 'POST', { ...d, customer_id: Number(b.id) }); done('Vehicle added'); } }); },
  async reorder() { const supplier_id = $('#orderFrom').value, items = [...document.querySelectorAll('.pick:checked')].map(c => ({ item: 'p' + c.dataset.id, qty: $('#q' + c.dataset.id).value })); if (!supplier_id) throw Error('Choose a supplier'); if (!items.length) throw Error('Tick the parts to order'); const p = await send('reorder', 'POST', { supplier_id, items }); toast('Purchase made. Check it, then send it to the supplier.'); location.hash = '#/purchases/' + p.id; },
  siteSettings() { const s = rows[0]; form('Website and bookings', [F('site_phone', 'Phone', 'tel'), F('site_whatsapp', 'WhatsApp number', 'tel', { hint: '10-digit mobile number' }), F('site_address', 'Workshop address', 'textarea'), F('site_hours', 'Opening hours', 'text', { full: true, placeholder: 'Monday to Saturday, 9 am to 7 pm' }), F('site_map', 'Google Maps link', 'url', { full: true, hint: 'In Google Maps, press Share and copy the link' }), F('bookings_per_day', 'Most bookings per day', 'number', { hint: 'Leave empty for no limit' })], { values: s, save: async d => { await send('settings', 'PUT', d); done('Saved. Your website shows it now.'); } }); },
  template: b => download(`black-gold-${b.kind}-template.csv`, IMPORTS[b.kind].columns.map(c => c[1]).join(',') + '\r\n', 'text/csv;charset=utf-8'),
  importFile(b) {
    const spec = IMPORTS[b.kind];
    form(`Import ${spec.label}`, [F('file', 'Excel or CSV file', 'file', { required: true, full: true })], { button: 'Check the file', note: `${spec.note} You see a summary before anything is saved.`, ready: el => { el.elements.namedItem('file').accept = '.xlsx,.csv'; el.querySelector('.field').insertAdjacentHTML('afterend', `<div class="field full"><p>Columns it reads: ${esc(spec.columns.map(c => c[1]).join(', '))}</p><div>${btn('Download an empty sheet', 'template', { kind: b.kind }, 'outline')}</div></div>`); }, save: async () => {
      const list = importRows(await readSheet(document.querySelector('#f_file').files[0]), spec), path = 'import/' + (spec.kind || b.kind), check = await api(path, 'POST', { rows: list });
      const yes = await new Promise(ok => { const d = openDialog(`<h2>Check before importing</h2><p><b>${check.added}</b> will be added. <b>${check.already}</b> are already here and stay as they are. <b>${check.problems.length}</b> can’t be imported.</p>${check.problems.length ? table(['Row', 'Name', 'Problem'], check.problems.slice(0, 100).map(p => [p.row, esc(p.name), `<div class="wrap">${esc(p.error)}</div>`]), '') + '<p class="muted">Fix these rows in your file and import it again later. Rows already added are skipped.</p>' : ''}<div class="modal-foot"><button type="button" class="outline" data-close>Go back</button>${check.added ? `<button type="button" class="primary" data-yes>Import ${check.added}</button>` : ''}</div>`); let go = false; const y = d.querySelector('[data-yes]'); if (y) y.onclick = () => { go = true; d.close(); }; d.addEventListener('close', () => ok(go)); });
      if (!yes) throw Object.assign(Error('Stopped'), { quiet: true });
      const r = await api(path, 'POST', { rows: list, save: true }); done(`${r.added} added`);
    } });
  },
  cancelInvoice(b) { form('Cancel invoice', [F('reason', 'Why?', 'text', { required: true, full: true })], { button: 'Cancel invoice', note: 'The number stays used and a credit note is made for the full amount. You can then correct the job and make a new invoice.', save: async d => { const r = await send(`invoices/${b.id}/cancel`, 'POST', d); done(`Cancelled with credit note ${r.credit_note_no}`); } }); },
  pay(b) { form('Take payment', payFields(b.left), { note: b.left ? `Left to pay: ${money(b.left)}` : 'This is an advance. It is taken off the invoice.', button: 'Save payment', save: async d => { const r = await send(`jobs/${b.id}/payment`, 'POST', d); done(r.balance > 0 ? `Saved. ${money(r.balance)} left to pay.` : 'Saved. Fully paid.'); } }); },
  refund(b) { form('Refund', payFields(''), { note: `The customer has paid ${money(b.left)}.`, button: 'Save refund', save: async d => { await send(`jobs/${b.id}/payment`, 'POST', { ...d, kind: 'Refund' }); done('Refund saved'); } }); },
  voidPay(b) { form('Remove payment', [F('reason', 'Why?', 'text', { required: true, full: true })], { button: 'Remove payment', note: 'Use this for a typing mistake. If money went back to the customer, use Refund.', save: async d => { await send(`payments/${b.id}/void`, 'POST', d); done('Payment removed'); } }); },
  jobAdd: b => editRecord(b.t, null, { job_id: current.job.id }),
  photo() { form('Add photos', [F('stage', 'When?', 'select', { options: ['Before', 'During', 'After'], required: true, value: isOpenJob(current.job) && current.photos.length ? 'After' : 'Before' }), F('caption', 'Caption'), F('files', 'Photos', 'file', { required: true, full: true })], { button: 'Add photos', ready: el => { el.elements.files.accept = 'image/*'; el.elements.files.multiple = true; }, save: async d => { const files = [...document.querySelector('#f_files').files]; for (const f of files) await api(`jobs/${current.job.id}/photos?stage=${d.stage}&caption=${encodeURIComponent(d.caption || '')}`, 'POST', await shrink(f)); done(`${files.length} photo${files.length > 1 ? 's' : ''} added`); } }); },
  async removePhoto(b) { if (await ask('Delete this photo? It can’t be brought back.', 'Delete', true)) { await send('photos/' + b.id, 'DELETE'); done('Deleted'); } },
  async convert(b) { const booking = find(b.id), go = async d => { const j = await send(`bookings/${b.id}/convert`, 'POST', d); toast(`${j.job_no} created`); location.hash = '#/jobs/' + j.job_id; }; if (booking.vehicle_number) return go({}); form('Create job', [F('registration', 'Vehicle registration', 'text', { required: true, full: true })], { button: 'Create job', save: go }); },
  async portalCode(b) { const r = await send(`customers/${b.id}/portal-code`), text = `Hello ${r.name}, your Black Gold Mechanic Works portal code is ${r.code}. Sign in with your mobile number ${r.phone}${portalLink() ? ' at ' + portalLink() : ''}. The code works once, within 24 hours.`; openDialog(`<h2>Portal code for ${esc(r.name)}</h2><p class="stat-value">${esc(r.code)}</p><p>They sign in to the customer portal with ${esc(r.phone)} and this code. It works once, within 24 hours.</p><div class="modal-foot"><button type="button" class="outline" data-close>Close</button>${waLink('Send on WhatsApp', r.phone, text)}</div>`); },
  adjust(b) { const p = find(b.id); form(`Correct stock: ${p.name}`, [F('counted', `Counted stock (${p.unit || 'Nos'})`, 'number', { required: true, value: p.stock }), F('reason', 'Reason', 'text', { required: true, placeholder: 'Damaged, lost, counted again' })], { save: async d => { await send(`inventory/${p.id}/adjust`, 'POST', d); done('Stock corrected'); } }); },
  async purchase(b) { const s = await api('suppliers'); if (!s.length) { toast('Add the supplier first', true); location.hash = '#/suppliers'; return; } form(b.id ? 'Edit purchase' : 'New purchase', [F('supplier_id', 'Supplier', 'select', { required: true, options: s.map(x => [x.id, x.name]) }), F('date', 'Date', 'date', { value: isoDay(), required: true }), F('invoice_ref', 'Supplier’s bill number'), F('status', 'Status', 'select', { options: ['Draft', 'Ordered'], value: 'Draft', required: true, hint: 'Stock is added when you press “Receive stock”' }), F('notes', 'Notes', 'textarea')], { values: b.id ? current.purchase : {}, save: async d => { if (b.id) { await send('purchases/' + b.id, 'PUT', d); return done('Saved'); } const p = await send('purchases', 'POST', d); location.hash = '#/purchases/' + p.id; } }); },
  async purchaseLine() { const items = await api('inventory'); form('Add item', [F('inventory_id', 'Part', 'select', { full: true, empty: 'Not kept in stock', options: items.filter(p => p.active).map(p => [p.id, `${p.name} ${p.sku || ''}`]) }), F('description', 'Description', 'text', { full: true, required: true }), F('qty', 'Quantity', 'number', { required: true, value: 1 }), F('cost', 'Cost each before GST (₹)', 'money', { required: true }), gstField('As printed on the supplier’s bill')], { button: 'Add', ready: el => { const flip = () => { showField(el, 'description', !el.elements.inventory_id.value); const p = items.find(x => x.id === Number(el.elements.inventory_id.value)); if (p) { el.elements.cost.value = p.cost || ''; el.elements.gst_rate.value = String(p.gst_rate); } }; el.elements.inventory_id.onchange = flip; flip(); }, save: async d => { await send(`purchases/${current.purchase.id}/lines`, 'POST', d); done('Added'); } }); },
  async removePurchaseLine(b) { await send(`purchases/${current.purchase.id}/lines/${b.id}`, 'DELETE'); done('Removed'); },
  async receive(b) { if (await ask('Add these items to stock? After this the purchase can’t be changed.', 'Receive stock')) { await send(`purchases/${b.id}/receive`); done('Stock added'); } },
  payPurchase(b) { form('Pay supplier', payFields(b.left), { note: `Left to pay: ${money(b.left)}`, save: async d => { await send(`purchases/${b.id}/payment`, 'POST', d); done('Payment saved'); } }); },
  async unreceive(b) { if (await ask('Take these items out of stock again and reopen the purchase?', 'Undo receiving', true)) { await send(`purchases/${b.id}/undo-receive`); done('Stock taken out. You can change the purchase now.'); } },
  async removeSupplierPay(b) { if (await ask('Remove this payment to the supplier? Use this only for a mistake.', 'Remove', true)) { await send('supplier_payments/' + b.id, 'DELETE'); closeDialogs(); done('Payment removed'); } },
  async oldPayments(b) { const list = await api(`suppliers/${b.id}/payments`); openDialog(`<h2>Payments on old balance</h2>${table(['Date', '#Amount', 'Paid by', ''], list.map(x => [day(x.date), money(x.amount), esc(x.mode || '—'), manages() ? btn('Remove', 'removeSupplierPay', { id: x.id }) : '']), 'No payments yet.')}<div class="modal-foot"><button type="button" class="outline" data-close>Close</button></div>`); },
  supplierPay(b) { form('Pay old balance', payFields(''), { note: 'For the balance from before using this system. Pay newer bills from the purchase itself.', save: async d => { await send(`suppliers/${b.id}/payment`, 'POST', d); done('Payment saved'); } }); },
  async checkIn() { await send('shifts/check-in'); done('Checked in'); }, async checkOut() { await send('shifts/check-out'); done('Checked out'); },
  async shift(b) { const s = await api('staff'), row = b.id && find(b.id); form(row ? 'Edit attendance' : 'Add attendance', [F('staff_id', 'Name', 'select', { required: true, options: s.filter(x => x.active || x.id === row?.staff_id).map(x => [x.id, x.name]) }), F('date', 'Date', 'date', { required: true, value: isoDay() }), F('check_in', 'In', 'time', { required: true }), F('check_out', 'Out', 'time'), F('notes', 'Notes', 'text', { full: true })], { values: row || {}, save: async d => { await send('shifts' + (row ? '/' + row.id : ''), row ? 'PUT' : 'POST', d); done('Saved'); } }); },
  salary(b) { const s = find(b.id); form(`Pay ${s.name}`, [F('base', 'Basic pay (₹)', 'money', { required: true, value: s.base, hint: `${s.days} days present` }), F('commission', 'Commission (₹)', 'money', { value: s.commission, hint: `${s.commission_rate || 0}% of ${money(s.labour)}` }), F('bonus', 'Bonus (₹)', 'money'), F('deductions', 'Deductions or advance (₹)', 'money'), F('mode', 'Paid by', 'select', { options: MODES, required: true, value: 'Cash' }), F('notes', 'Notes')], { button: 'Save payment', note: 'This is also added to your expenses.', save: async d => { const r = await send('salaries', 'POST', { ...d, staff_id: s.id, month: s.month }); done(`${money(r.net)} paid to ${s.name}`); } }); },
  async undoSalary(b) { if (await ask('Undo this salary payment? Its expense is removed too.', 'Undo', true)) { await send('salaries/' + b.id, 'DELETE'); done('Salary payment removed'); } },
  reminded(b) { const r = rows[b.n]; api('reminders/log', 'POST', { kind: r.kind, ref_id: r.ref_id, due: r.due }).then(refresh).catch(e => toast(e.message, true)); return true; },
  async user(b) { const s = await api('staff'), u = b.id && find(b.id); form(u ? 'Edit login' : 'Add login', [F('full_name', 'Name', 'text', { required: true }), ...(u ? [] : [F('username', 'Username', 'text', { required: true })]), F('role', 'Role', 'select', { required: true, value: 'mechanic', options: [['owner', 'Owner'], ['manager', 'Manager'], ['accountant', 'Accountant'], ['mechanic', 'Mechanic']] }), F('staff_id', 'Staff record', 'select', { empty: 'Not linked', options: s.map(x => [x.id, x.name]), hint: 'Needed for check-in and “my jobs”' }), ...(u ? [] : [F('password', 'First password', 'text', { required: true, hint: 'At least 10 characters. They can change it after signing in.' })])], { values: u || {}, save: async d => { await send('users' + (u ? '/' + u.id : ''), u ? 'PUT' : 'POST', d); done('Saved'); } }); },
  resetPassword(b) { const u = find(b.id); form(`New password for ${u.full_name}`, [F('password', 'New password', 'text', { required: true, full: true, hint: 'At least 10 characters. They are signed out everywhere.' })], { save: async d => { await send(`users/${u.id}/reset-password`, 'POST', d); done('Password set'); } }); },
  async toggleUser(b) { const u = find(b.id); if (b.on === '0' && !await ask(`Switch off ${u.full_name}’s login? They are signed out at once.`, 'Switch off', true)) return; await send('users/' + u.id, 'PUT', { active: Number(b.on) }); done(b.on === '1' ? 'Login switched on' : 'Login switched off'); },
  settings() { const s = rows[0]; form('Business details', [F('business_name', 'Registered business name', 'text', { full: true }), F('address', 'Address', 'textarea'), F('phone', 'Phone', 'tel'), F('email', 'Email', 'email'), F('gstin', 'GSTIN', 'text', { hint: 'Leave empty if you are not registered. No GST is added then.' }), F('gst_scheme', 'GST type', 'select', { options: [['regular', 'Regular'], ['composition', 'Composition']], value: 'regular', required: true }), F('invoice_prefix', 'Invoice prefix', 'text', { placeholder: 'BG', hint: 'Up to 5 letters or numbers' }), F('default_sac', 'Usual SAC code for labour', 'text', { hint: 'Ask your accountant' }), F('upi_id', 'UPI ID', 'text', { placeholder: 'name@bank', hint: 'Prints a payment QR on unpaid invoices' }), F('website_url', 'Website address', 'url'), F('bank_details', 'Bank details', 'textarea'), F('invoice_terms', 'Terms on invoices', 'textarea'), F('estimate_terms', 'Terms on estimates', 'textarea')], { values: { ...s, gst_scheme: s.gst_scheme || 'regular' }, save: async d => { await send('settings', 'PUT', d); done('Saved'); } }); },
  async backup() { await send('backups'); done('Backup saved'); },
  async getBackup(b) { const r = await fetch('/api/backups/' + b.name, { headers: { Authorization: 'Bearer ' + token } }); if (!r.ok) throw Error('The backup could not be downloaded'); download(b.name, await r.blob()); }
};
async function shrink(file) {
  let img;
  try { img = await createImageBitmap(file); } catch { throw Error(`${file.name} can’t be read as a photo. Use a JPG or PNG.`); }
  const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(Error('That photo could not be prepared')), 'image/jpeg', 0.82));
}

/* ---------- reading Excel files ---------- */
const IMPORTS = {
  customers: { label: 'customers', note: 'One row for each vehicle. A customer with two vehicles gets two rows.', columns: [['name', 'Name', 'customer', 'customername', 'fullname'], ['phone', 'Mobile', 'mobilenumber', 'mobileno', 'phone', 'phonenumber', 'phoneno', 'contact', 'contactnumber'], ['email', 'Email', 'emailid', 'emailaddress'], ['address', 'Address'], ['gstin', 'GSTIN', 'gst', 'gstno', 'gstnumber'], ['registration', 'Registration', 'registrationnumber', 'registrationno', 'vehiclenumber', 'vehicleno', 'regno', 'vehicleregistration'], ['make_model', 'Make and model', 'vehicle', 'model', 'vehiclemodel', 'makemodel'], ['fuel', 'Fuel', 'fueltype'], ['odometer', 'Odometer', 'km', 'kms', 'odometerkm']] },
  inventory: { kind: 'parts', label: 'parts', note: 'One row for each part.', columns: [['name', 'Part name', 'name', 'part', 'item', 'itemname', 'description'], ['sku', 'Part code', 'code', 'sku', 'partno', 'partnumber', 'itemcode'], ['category', 'Type', 'category'], ['unit', 'Unit', 'uom'], ['stock', 'Stock', 'qty', 'quantity', 'currentstock', 'openingstock', 'instock'], ['min_stock', 'Low stock level', 'minstock', 'minimumstock', 'reorderlevel', 'lowlevel'], ['cost', 'Cost', 'costprice', 'purchaseprice', 'purchasecost', 'purchaserate'], ['sale_price', 'Selling price', 'saleprice', 'sellingrate', 'price', 'rate', 'mrp'], ['gst_rate', 'GST rate', 'gst', 'gstpercent', 'tax'], ['hsn', 'HSN code', 'hsn', 'hsnsac'], ['supplier', 'Supplier', 'vendor', 'usualsupplier']] }
};
const plain = v => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function importRows(sheet, spec) {
  // The heading row is the first one that names the main column; anything above it (a title, say) is skipped.
  const which = cell => { const c = plain(cell); return c ? spec.columns.find(([, label, ...other]) => plain(label) === c || other.includes(c))?.[0] : undefined; };
  const at = sheet.findIndex(r => r.some(c => which(c) === 'name'));
  if (at < 0) throw Error(`No “${spec.columns[0][1]}” heading was found. Use the empty sheet as a guide.`);
  const keys = sheet[at].map(which), out = [];
  sheet.slice(at + 1).forEach((r, i) => { const row = {}; keys.forEach((k, n) => { const v = String(r[n] ?? '').trim(); if (k && v && !(k in row)) row[k] = ['cost', 'sale_price', 'stock', 'min_stock', 'gst_rate', 'odometer'].includes(k) ? v.replace(/^(₹|rs\.?)\s*/i, '').replace(/,/g, '').replace(/%$/, '').trim() : v; }); if (Object.keys(row).length) out.push({ ...row, row: at + i + 2 }); });
  if (!out.length) throw Error('There are no rows under the headings');
  return out;
}
async function readSheet(file) {
  if (file.size > 5e6) throw Error('That file is too big. Split it into smaller files.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) try { return await readXlsx(bytes); } catch (e) { console.error(e); throw Error('That Excel file can’t be read. Save it again as .xlsx or CSV.'); }
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw Error('This is an old or password-protected Excel file. In Excel, save it as .xlsx without a password.');
  let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
  return readCsv(text.replace(/^\ufeff/, ''));
}
function readCsv(text) {
  const line = text.split('\n')[0], sep = [',', ';', '\t'].sort((a, b) => line.split(b).length - line.split(a).length)[0], out = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { out.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { out.at(-1).push(cell); cell = ''; out.push([]); }
    else if (c !== '\r') cell += c;
  }
  out.at(-1).push(cell);
  return out;
}
// An .xlsx file is a zip of XML files. This reads the first sheet.
async function readXlsx(bytes) {
  const view = new DataView(bytes.buffer), files = {};
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  let p = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    const size = view.getUint32(p + 20, true), nameLength = view.getUint16(p + 28, true), start = view.getUint32(p + 42, true);
    files[new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLength))] = { method: view.getUint16(p + 10, true), size, start };
    p += 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
  const xml = async name => {
    const f = files[name]; if (!f) return null;
    const from = f.start + 30 + view.getUint16(f.start + 26, true) + view.getUint16(f.start + 28, true), data = bytes.subarray(from, from + f.size);
    const text = f.method ? await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : new TextDecoder().decode(data);
    return new DOMParser().parseFromString(text, 'application/xml');
  };
  const tags = (node, name) => [...node.getElementsByTagNameNS('*', name)];
  const text = node => tags(node, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join('');
  const first = tags(await xml('xl/workbook.xml'), 'sheet')[0], id = [...first.attributes].find(a => a.localName === 'id' && a.prefix).value;
  const target = tags(await xml('xl/_rels/workbook.xml.rels'), 'Relationship').find(r => r.getAttribute('Id') === id).getAttribute('Target');
  const shared = await xml('xl/sharedStrings.xml'), strings = shared ? tags(shared, 'si').map(text) : [];
  const out = [];
  for (const row of tags(await xml(target.startsWith('/') ? target.slice(1) : 'xl/' + target), 'row')) {
    const cells = [];
    tags(row, 'c').forEach((c, i) => {
      const ref = (c.getAttribute('r') || '').replace(/\d/g, ''), col = ref ? [...ref].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1 : i, type = c.getAttribute('t'), v = tags(c, 'v')[0]?.textContent ?? '';
      cells[col] = type === 's' ? strings[v] : type === 'inlineStr' ? text(c) : type === 'e' ? '' : type || v === '' ? v : String(Number(v));
    });
    out[Number(row.getAttribute('r') || out.length + 1) - 1] = Array.from(cells, x => x ?? '');
  }
  return Array.from(out, r => r || []);
}

/* ---------- navigation ---------- */
const MENU = [
  ['Workshop', [['dashboard', 'Dashboard'], ['jobs', 'Jobs'], ['counter', 'Counter sales', 'office'], ['bookings', 'Bookings', 'office'], ['calendar', 'Booking calendar', 'office'], ['customers', 'Customers', 'office'], ['vehicles', 'Vehicles'], ['reminders', 'Reminders', 'office'], ['inspections', 'Inspections'], ['warranties', 'Warranties', 'office'], ['services', 'Services and prices'], ['packages', 'Service packages', 'office']]],
  ['Money', [['invoices', 'Invoices', 'office'], ['payments', 'Payments', 'office'], ['expenses', 'Expenses', 'office'], ['reports', 'Reports', 'office']]],
  ['Parts', [['inventory', 'Inventory', 'office'], ['reorder', 'Reorder list', 'office'], ['purchases', 'Purchases', 'office'], ['suppliers', 'Suppliers', 'office'], ['stock_movements', 'Stock history', 'office']]],
  ['Team', [['shifts', 'Attendance'], ['staff', 'Staff', 'office'], ['salaries', 'Salaries', 'payroll'], ['users', 'Staff logins', 'owner'], ['activity', 'Activity log', 'owner']]],
  ['Setup', [['settings', 'Settings and backups', 'owner']]]
];
const allowed = who => !who || (who === 'office' ? office() : who === 'payroll' ? can('owner', 'accountant') : can('owner'));
const menuItem = key => MENU.flatMap(g => g[1]).find(i => i[0] === key && allowed(i[2]));
function banner() { $('#banner').innerHTML = me?.must_change ? `<div class="notice row">You are still using a starter or temporary password. Change it so nobody else can sign in as you. ${btn('Change password', 'password', {}, 'primary')}</div>` : ''; }
async function render(keepPlace) {
  const [, key, ...args] = (location.hash || '#/dashboard').split('/'), item = menuItem(key) || menuItem('dashboard'), no = ++routeNo, y = scrollY;
  document.querySelectorAll('#nav a').forEach(a => a.hash === '#/' + item[0] ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  $('#pageTitle').textContent = item[1]; document.title = `${item[1]} | Black Gold`;
  if (!keepPlace) { $('#content').innerHTML = '<div class="empty">Loading…</div>'; $('#sidebar').classList.remove('open'); }
  let html;
  try { html = await pages[item[0]](...args.map(decodeURIComponent)); } catch (e) { if (e.quiet) return; html = `<div class="notice">${esc(e.message)}</div>`; }
  if (no !== routeNo) return; // a newer page was opened meanwhile
  $('#content').innerHTML = html;
  scrollTo(0, keepPlace ? y : 0);
  document.querySelectorAll('img[data-photo]').forEach(async i => { try { i.src = await photoUrl(i.dataset.photo); } catch { i.alt = 'Photo could not be loaded'; } });
}
const refresh = () => render(true);
addEventListener('hashchange', () => { closeDialogs(); if (me) render(); });
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-do]');
  if (!b || b.disabled) return;
  if (b.tagName !== 'A') { e.preventDefault(); b.disabled = true; }
  try { await actions[b.dataset.do](b.dataset); } catch (err) { if (!err.quiet) toast(err.message, true); }
  b.disabled = false;
});
document.addEventListener('input', e => { if (e.target.id !== 'search') return; const words = e.target.value.toLowerCase().split(/\s+/).filter(Boolean); document.querySelectorAll('#content tbody tr').forEach(tr => { const text = tr.textContent.toLowerCase(); tr.hidden = !words.every(w => text.includes(w)); }); });
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'month' && t.value) location.hash = '#/salaries/' + t.value;
  if (t.id === 'orderFrom') document.querySelectorAll('.pick').forEach(c => { const p = rows.find(x => x.id === Number(c.dataset.id)); c.checked = p.suggested > 0 && (!p.supplier_id || !t.value || p.supplier_id === Number(t.value)); });
  if (t.id === 'jobFilter') { $('#jobList').innerHTML = jobTable(rows.filter(j => t.value === 'open' ? isOpenJob(j) : !t.value || j.work_status === t.value)); $('#search').dispatchEvent(new Event('input', { bubbles: true })); }
  if (t.id === 'jobStatus') {
    const id = current.job.id, status = t.value;
    if (status === 'Delivered') { t.value = current.job.work_status; const v = (await api(`vehicles/${current.job.vehicle_id}/history`)).vehicle, soon = new Date(); soon.setMonth(soon.getMonth() + 6); return form('Deliver vehicle', [F('next_service_date', 'Next service date', 'date', { value: isoDay(soon) }), F('next_service_km', 'Next service at (km)', 'number', { value: v.next_service_km > v.odometer ? v.next_service_km : '' })], { button: 'Deliver', note: 'You get a reminder when the next service is due.', save: async d => { await send(`jobs/${id}/status`, 'POST', { status, ...d }); done('Delivered'); } }); }
    try { await send(`jobs/${id}/status`, 'POST', { status }); toast('Status changed'); } catch (err) { if (!err.quiet) toast(err.message, true); }
    refresh();
  }
});
document.addEventListener('submit', e => { if (e.target.id !== 'range') return; e.preventDefault(); const f = e.target.elements; location.hash = `#/reports/${f.from.value}/${f.to.value}`; });

/* ---------- sign in ---------- */
function signedOut(message) { localStorage.removeItem('bg_token'); token = ''; me = null; routeNo++; closeDialogs(); $('#content').innerHTML = ''; $('#appShell').hidden = true; $('#loginScreen').hidden = false; $('#loginError').textContent = message; $('#loginUser').focus(); }
function signedIn(user) {
  me = user;
  $('#loginScreen').hidden = true; $('#appShell').hidden = false; $('#loginPass').value = '';
  $('#signedUser').textContent = `${me.name} (${me.role})`;
  $('#nav').innerHTML = MENU.map(([title, items]) => { const show = items.filter(i => allowed(i[2])); return show.length ? `<div class="nav-group">${esc(title)}</div>${show.map(i => `<a href="#/${i[0]}">${esc(i[1])}</a>`).join('')}` : ''; }).join('');
  banner(); render();
}
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const b = e.target.querySelector('button'); b.disabled = true; $('#loginError').textContent = '';
  try { const d = await api('auth/login', 'POST', { username: $('#loginUser').value, password: $('#loginPass').value }); token = d.token; localStorage.setItem('bg_token', token); if (d.user.role === 'mechanic') location.hash = '#/jobs'; signedIn(d.user); }
  catch (err) { $('#loginError').textContent = err.message; }
  b.disabled = false;
});
(async () => {
  if (!token) return signedOut('');
  try { signedIn(await api('auth/me')); } catch (e) { signedOut(/reach/.test(e.message) ? e.message : ''); }
})();
