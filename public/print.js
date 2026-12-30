'use strict';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const rs = n => (n < 0 ? '−' : '') + '₹' + Math.abs(Number(n || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = v => v ? v.slice(0, 10).split('-').reverse().join('/') : '';
const ONES = 'Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(' '), TENS = '  Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split(' ');
function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
  for (const [size, name] of [[1e7, 'Crore'], [1e5, 'Lakh'], [1000, 'Thousand'], [100, 'Hundred']]) if (n >= size) return `${words(Math.floor(n / size))} ${name}${n % size ? ' ' + words(n % size) : ''}`;
}
const q = new URLSearchParams(location.search), type = q.get('type'), portal = q.get('from') === 'portal';
const p = (label, v) => v ? `<p>${label ? label + ': ' : ''}${esc(v)}</p>` : '';
const party = c => `<h3>Customer</h3><p><b>${esc(c.name)}</b></p>${p('', c.phone)}${c.address ? `<p class="pre">${esc(c.address)}</p>` : ''}${p('GSTIN', c.gstin)}`;
const car = (v, km) => !v.registration ? '' : `<h3>Vehicle</h3><p><b>${esc(v.registration)}</b></p>${p('', v.make_model)}${p('Odometer', km ? Number(km).toLocaleString('en-IN') + ' km' : '')}`;
const head = (d, title, details) => `<header><div><h1>${esc(d.business.name)}</h1>${d.business.address ? `<p class="pre">${esc(d.business.address)}</p>` : ''}${p('Phone', d.business.phone)}${p('', d.business.email)}${p('GSTIN', d.business.gstin)}${p('State', d.business.gstin && d.business.state)}</div><div class="right"><h2>${title}</h2>${details}</div></header>`;
const total = (l, n, cls = '') => `<tr class="${cls}"><td>${l}</td><td class="n">${rs(n)}</td></tr>`;
const taxTotals = t => t.igst ? total('IGST', t.igst) : t.cgst ? total('CGST', t.cgst) + total('SGST', t.sgst) : '';

function invoice(d) {
  const credit = type === 'credit', i = d.invoice, gst = i.scheme === 'regular', cancelled = !!i.credit_note_no, inter = i.igst > 0, shared = d.lines.some(l => l.discount);
  const title = credit ? 'Credit Note' : gst ? 'Tax Invoice' : i.scheme === 'composition' ? 'Bill of Supply' : 'Invoice';
  const heads = ['#', 'Description', ...(gst ? ['HSN/SAC'] : []), 'Qty', 'Rate', 'Amount', ...(shared ? ['Discount'] : []), ...(gst ? ['Taxable value', ...(inter ? ['IGST'] : ['CGST', 'SGST'])] : [])];
  const tax = (rate, n) => `<td class="n">${rs(n)}<br><small>${rate}%</small></td>`;
  return head(d, title, `${credit ? p('Number', i.credit_note_no) + p('Date', day(i.cancelled_date)) + p('For invoice', `${i.invoice_no} dated ${day(i.date)}`) : p('Number', i.invoice_no) + p('Date', day(i.date))}${p(/-CS-/.test(d.job_no) ? 'Sale' : 'Job', d.job_no)}${gst ? p('Place of supply', `${i.place_name} (${i.place_of_supply})`) + '<p>Reverse charge: No</p>' : ''}`) +
    (i.scheme === 'composition' ? '<p>Composition taxable person, not eligible to collect tax on supplies</p>' : '') +
    (credit ? p('Reason', i.cancel_reason) : cancelled ? `<div class="stamp">CANCELLED</div><p>Credit note ${esc(i.credit_note_no)} dated ${day(i.cancelled_date)} for the full ${rs(i.total)}. Reason: ${esc(i.cancel_reason)}</p>` : '') +
    `<div class="two"><div>${party(d.customer)}</div><div>${car(d.vehicle, d.vehicle.odometer)}</div></div>
    <table><thead><tr>${heads.map((h, n) => `<th class="${n > 1 && h !== 'HSN/SAC' ? 'n' : ''}">${h}</th>`).join('')}</tr></thead><tbody>${d.lines.map((l, n) => `<tr><td>${n + 1}</td><td>${esc(l.description)}</td>${gst ? `<td>${esc(l.hsn)}</td>` : ''}<td class="n">${l.qty}</td><td class="n">${rs(l.rate)}</td><td class="n">${rs(l.amount)}</td>${shared ? `<td class="n">${rs(l.discount)}</td>` : ''}${gst ? `<td class="n">${rs(l.taxable)}</td>${inter ? tax(l.gst_rate, l.igst) : tax(l.gst_rate / 2, l.cgst) + tax(l.gst_rate / 2, l.sgst)}` : ''}</tr>`).join('')}</tbody></table>
    <div class="foot"><div><p class="words">Rupees ${words(Math.round(i.total))} only</p>${d.business.bank_details ? `<h3>Bank details</h3><p class="pre">${esc(d.business.bank_details)}</p>` : ''}${d.qr ? `<div class="qr"><img src="${esc(d.qr)}" alt="UPI payment QR code"><div><b>Scan to pay ${rs(i.balance)}</b><p>Any UPI app</p></div></div>` : ''}${d.terms ? `<h3>Terms</h3><p class="pre">${esc(d.terms)}</p>` : ''}</div>
    <table><tbody>${total('Subtotal', i.subtotal)}${i.discount ? total('Discount', -i.discount) : ''}${gst ? total('Taxable value', i.taxable) + taxTotals(i) : ''}${i.round_off ? total('Rounding', i.round_off) : ''}${total('Total', i.total, 'big')}${cancelled ? '' : total('Paid', i.paid) + total('Left to pay', i.balance)}</tbody></table></div>
    <div class="sign"><div>Customer</div><div>For ${esc(d.business.name)}<br>Authorised signatory</div></div>`;
}
function estimate(d) {
  const t = d.totals, a = d.approval;
  return head(d, 'Estimate', `${p('Job', d.job.job_no)}${p('Date', day(d.job.date))}${p('Promised', day(d.job.promised_date))}`) +
    `<div class="two"><div>${party(d.customer)}</div><div>${car(d.vehicle, d.vehicle.odometer)}</div></div><h3>Request</h3><p>${esc(d.job.complaint)}</p>${d.job.diagnosis ? `<h3>Diagnosis</h3><p>${esc(d.job.diagnosis)}</p>` : ''}
    <table><thead><tr><th>#</th><th>Description</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Amount</th></tr></thead><tbody>${d.lines.map((l, n) => `<tr><td>${n + 1}</td><td>${esc(l.description)}</td><td class="n">${l.qty}</td><td class="n">${rs(l.rate)}</td><td class="n">${rs(l.amount)}</td></tr>`).join('')}</tbody></table>
    <div class="foot"><div><p>This is an estimate, not an invoice. We ask you first if the cost goes up.</p>${a ? `<p><b>${esc(a.decision)}</b> by ${esc(a.by_name)} on ${day(a.at)} (${esc(a.method)}), ${rs(a.total)}</p>` : ''}${d.terms ? `<h3>Terms</h3><p class="pre">${esc(d.terms)}</p>` : ''}</div><table><tbody>${total('Subtotal', t.subtotal)}${t.discount ? total('Discount', -t.discount) : ''}${taxTotals(t)}${t.round_off ? total('Rounding', t.round_off) : ''}${total('Estimated total', t.total, 'big')}</tbody></table></div>
    <div class="sign"><div>Customer approval</div><div>For ${esc(d.business.name)}</div></div>`;
}
function jobcard(d) {
  const j = d.job, blank = '<tr class="blank"><td></td><td></td><td></td></tr>';
  return head(d, 'Job Card', `${p('Job', j.job_no)}${p('Received', day(j.date))}${p('Promised', day(j.promised_date))}${p('Mechanic', j.staff_name)}${p('Priority', j.priority)}`) +
    `<div class="two"><div>${party({ ...d.customer, gstin: '' })}</div><div>${car(d.vehicle, d.vehicle.odometer)}${p('Fuel level', j.fuel_level)}${p('Chassis', d.vehicle.vin)}</div></div>
    <h3>Customer’s request</h3><p class="pre">${esc(j.complaint)}</p><h3>Diagnosis</h3><p class="pre">${esc(j.diagnosis || '')}&nbsp;</p>
    <table><thead><tr><th>Work or part</th><th class="n">Qty</th><th>Done by / notes</th></tr></thead><tbody>${d.lines.map(l => `<tr><td>${esc(l.description)}</td><td class="n">${l.qty}</td><td></td></tr>`).join('')}${blank.repeat(4)}</tbody></table>
    ${d.inspections.length ? `<table><thead><tr><th>Checked</th><th>Condition</th><th>Notes</th></tr></thead><tbody>${d.inspections.map(i => `<tr><td>${esc(i.item)}</td><td>${esc(i.condition)}</td><td>${esc(i.notes)}</td></tr>`).join('')}</tbody></table>` : ''}
    <div class="sign"><div>Customer</div><div>Mechanic</div><div>Checked by</div></div>`;
}
document.querySelector('#print').onclick = () => print();
(async () => {
  const sheet = document.querySelector('#sheet');
  try {
    const make = { invoice, credit: invoice, estimate, jobcard }[type], id = Number(q.get('id'));
    if (!make || !id) throw Error('Open this page from a job or an invoice.');
    const r = await fetch(`/api/${portal ? 'portal/' : ''}documents/${type === 'credit' ? 'invoice' : type}/${id}`, { headers: { Authorization: 'Bearer ' + (localStorage.getItem(portal ? 'bg_customer_token' : 'bg_token') || '') } });
    const d = await r.json();
    if (!r.ok) throw Error(d.error);
    if (type === 'credit' && !d.invoice.credit_note_no) throw Error('This invoice has no credit note.');
    sheet.innerHTML = make(d);
    document.title = String((type === 'credit' ? d.invoice.credit_note_no : d.invoice?.invoice_no) || `${type === 'estimate' ? 'Estimate' : 'Job card'} ${d.job.job_no}`).replace(/\//g, '-');
  } catch (e) { sheet.innerHTML = `<p>${esc(e.message)}</p>`; }
})();
