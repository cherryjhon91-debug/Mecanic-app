'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const money = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const day = v => v ? v.slice(0, 10).split('-').reverse().join('/') : '';
let token = localStorage.getItem('bg_customer_token') || '', data = null;
async function call(path, body) {
  let r;
  try { r = await fetch('/api/portal/' + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) }); } catch { throw Error('Can’t reach the workshop. Check your connection and try again.'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(Error(d.error || 'That didn’t work. Try again.'), { status: r.status });
  return d;
}
function signIn(message = '') { localStorage.removeItem('bg_customer_token'); token = ''; $('#data').hidden = true; $('#signIn').hidden = false; $('#error').textContent = message; }
const doc = (type, id, label) => `<a class="outline" target="_blank" href="/print?type=${type}&id=${id}&from=portal">${label}</a>`;
function jobCard(j) {
  const waiting = ['Sent', 'Re-approval needed'].includes(j.approval_status) && !['Delivered', 'Cancelled'].includes(j.work_status);
  return `<div class="panel"><div class="panel-head"><h3>${esc(j.registration)} ${esc(j.make_model)}</h3><span class="pill gold">${esc(j.work_status)}</span></div>
    <p class="muted">${esc(j.job_no)}, received ${day(j.date)}${j.promised_date ? `, promised ${day(j.promised_date)}` : ''}</p><p>${esc(j.complaint)}</p>${j.diagnosis ? `<p class="muted">We found: ${esc(j.diagnosis)}</p>` : ''}
    ${j.lines.length ? `<div class="table-wrap"><table><tbody>${j.lines.map(l => `<tr><td class="wrap">${esc(l.description)}${l.qty !== 1 ? ' × ' + l.qty : ''}</td><td class="num">${money(l.amount)}</td></tr>`).join('')}${j.discount ? `<tr><td>Discount</td><td class="num">−${money(j.discount)}</td></tr>` : ''}${j.tax ? `<tr><td>GST</td><td class="num">${money(j.tax)}</td></tr>` : ''}<tr class="sum"><td>Total</td><td class="num">${money(j.total)}</td></tr></tbody></table></div>` : ''}
    ${waiting ? `<div class="notice">${j.approval_status === 'Re-approval needed' ? `You approved ${money(j.approved_total)}. The total is now ${money(j.total)}.` : 'Please check this estimate.'} We start after you approve.</div><div class="row"><button class="primary" data-answer="Approved" data-id="${j.id}">Approve ${money(j.total)}</button><button class="outline" data-answer="Declined" data-id="${j.id}">Decline</button></div>` : j.approval_status === 'Approved' ? `<p class="muted">You approved ${money(j.approved_total)}.</p>` : ''}
    <div class="row">${j.lines.length ? doc('estimate', j.id, 'Open estimate') : ''}</div>
    ${j.photos.length ? `<div class="photos">${j.photos.map(p => `<figure><img data-photo="${p.id}" alt="${esc(p.stage)} photo"><figcaption>${esc(p.stage)} ${esc(p.caption)}</figcaption></figure>`).join('')}</div>` : ''}</div>`;
}
async function load() {
  try { data = await call('summary'); } catch (e) { return signIn(e.status === 401 ? '' : e.message); }
  $('#signIn').hidden = true; $('#data').hidden = false;
  $('#data').innerHTML = `<div class="toolbar"><p>Hello ${esc(data.name)}</p><button class="outline" id="out">Sign out</button></div><div id="msg" class="login-error" role="alert"></div>
    <h2>Repairs and services</h2>${data.jobs.map(jobCard).join('') || '<p>Nothing yet.</p>'}
    <h2>Invoices</h2>${data.invoices.map(i => `<div class="panel row"><b>${esc(i.invoice_no)}</b><span>${day(i.date)}</span><span>${money(i.total)}</span><span class="pill ${i.status === 'Paid' ? 'green' : 'red'}">${esc(i.status)}</span>${i.status === 'Part paid' ? `<span>${money(i.total - i.paid)} left</span>` : ''}${doc('invoice', i.id, 'Open invoice')}</div>`).join('') || '<p>Nothing yet.</p>'}
    <h2>Your vehicles</h2>${data.vehicles.map(v => `<div class="panel"><b>${esc(v.registration)}</b> ${esc(v.make_model)}<p class="muted">${[v.next_service_date && `Next service ${day(v.next_service_date)}`, v.insurance_expiry && `Insurance until ${day(v.insurance_expiry)}`, v.puc_expiry && `PUC until ${day(v.puc_expiry)}`].filter(Boolean).join('<br>')}</p></div>`).join('')}`;
  $('#out').onclick = () => signIn();
  document.querySelectorAll('img[data-photo]').forEach(async i => { try { const r = await fetch('/api/portal/photos/' + i.dataset.photo, { headers: { Authorization: 'Bearer ' + token } }); if (!r.ok) throw 0; i.src = URL.createObjectURL(await r.blob()); } catch { i.alt = 'Photo could not be loaded'; } });
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-answer]');
  if (!b) return;
  if (b.dataset.sure !== '1' && b.dataset.answer === 'Declined') { b.dataset.sure = '1'; b.textContent = 'Press again to decline'; return; }
  b.disabled = true;
  try { await call(`jobs/${b.dataset.id}/decision`, { decision: b.dataset.answer, total: data.jobs.find(j => j.id === Number(b.dataset.id)).total }); await load(); $('#msg').textContent = ''; }
  catch (err) { await load(); if ($('#msg')) $('#msg').textContent = err.message; }
});
$('#form').addEventListener('submit', async e => {
  e.preventDefault(); $('#error').textContent = '';
  try { const d = await call('sign-in', { phone: $('#phone').value, code: $('#code').value }); token = d.token; localStorage.setItem('bg_customer_token', token); $('#code').value = ''; await load(); } catch (err) { $('#error').textContent = err.message; }
});
token ? load() : signIn();
