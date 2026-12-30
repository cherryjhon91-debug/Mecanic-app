const $ = s => document.querySelector(s);
const rupees = n => '₹' + Number(n || 0).toLocaleString('en-IN');

/* Oil gauge: mix between real oil colours as the kilometres go up. */
const OIL = [[0, [240, 174, 28]], [4000, [214, 134, 18]], [7000, [140, 74, 14]], [10000, [70, 36, 9]], [15000, [20, 11, 3]]];
const VERDICTS = [
  [1500, 'Fresh', 'The oil is still clear and gold. Nothing to do yet.'],
  [5000, 'Working', 'It darkens as it picks up soot and dirt. That’s normal. Check the level now and then.'],
  [8000, 'Check it', 'Many bikes are due by now. Cars usually have a little longer, depending on the oil.'],
  [11000, 'Due', 'Many car manuals ask for a change at around 10,000 km. Time to book.'],
  [Infinity, 'Overdue', 'Worn oil protects the engine less and can leave sludge behind. Change it soon.']
];
function oilAt(km) {
  const i = Math.max(1, OIL.findIndex(([k]) => k >= km));
  const [k0, a] = OIL[i - 1], [k1, b] = OIL[i];
  return a.map((v, n) => Math.round(v + (b[n] - v) * (km - k0) / (k1 - k0)));
}
function luminance(rgb) {
  const [r, g, b] = rgb.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function updateGauge() {
  const km = Number($('#km').value), rgb = oilAt(km), light = luminance(rgb) > 0.18, style = $('#oil').style;
  style.setProperty('--oil', `rgb(${rgb})`);
  style.setProperty('--on-oil', light ? '#140b02' : '#fff');
  style.setProperty('--oil-btn', light ? '#fff' : '#140b02');
  const label = km.toLocaleString('en-IN') + ' km';
  $('#kmOut').textContent = label;
  $('#km').setAttribute('aria-valuetext', label);
  const [, title, text] = VERDICTS.find(([max]) => km <= max);
  if ($('#verdictTitle').textContent !== title) { $('#verdictTitle').textContent = title; $('#verdictText').textContent = text; }
}
$('#km').addEventListener('input', updateGauge);
updateGauge();

/* Rates come from Services & Rates in the CRM. */
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
const servicesReady = (async () => {
  const box = $('#rateGroups');
  try {
    const res = await fetch('/api/public/services');
    if (!res.ok) throw Error();
    const services = await res.json(), groups = new Map();
    services.forEach(s => { const c = s.category || 'Other'; groups.set(c, [...(groups.get(c) || []), s]); });
    box.replaceChildren();
    if (!services.length) box.append(el('p', '', 'Tell us what you need in the booking form and we’ll give you a price.'));
    for (const [category, items] of groups) {
      const group = el('div'), list = el('ul'), options = document.createElement('optgroup');
      options.label = category;
      for (const s of items) {
        const row = el('li'), link = el('a');
        link.href = '#book'; link.dataset.service = s.name;
        link.append(el('span', 'rate-name', s.name), el('span', 'rate-price', s.price ? rupees(s.price) : 'Ask us'));
        if (s.duration) link.append(el('span', 'rate-time', s.duration));
        row.append(link); list.append(row); options.append(new Option(s.name, s.name));
      }
      group.append(el('h3', '', category), list); box.append(group); $('#service').append(options);
    }
  } catch { box.replaceChildren(el('p', '', 'Rates didn’t load. Refresh the page, or ask for a price in the booking form.')); }
})();

/* Any link with data-service fills in the booking form. */
function resetDone() { $('#done').hidden = true; $('#bookingForm').hidden = false; }
let autoNote = '';
document.addEventListener('click', async e => {
  const link = e.target.closest('[data-service]');
  if (!link) return;
  resetDone();
  const notes = $('#notes');
  if (!notes.value || notes.value === autoNote) notes.value = autoNote = link.dataset.note || '';
  await servicesReady;
  const select = $('#service'), wanted = link.dataset.service;
  select.value = [...select.options].some(o => o.value === wanted) ? wanted : 'Other';
});

/* Booking form */
const now = new Date();
$('#date').min = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
$('#year').textContent = now.getFullYear();
function fail(message, field) {
  $('#formError').textContent = message;
  if (field) { field.setAttribute('aria-invalid', 'true'); field.focus(); }
}
$('#bookingForm').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, button = form.querySelector('button');
  form.querySelectorAll('[aria-invalid]').forEach(f => f.removeAttribute('aria-invalid'));
  $('#formError').textContent = '';
  const data = Object.fromEntries(new FormData(form));
  if (!data.customer_name.trim()) return fail('Enter your name.', $('#name'));
  if (!/^(91|0)?\d{10}$/.test(data.phone.replace(/\D/g, ''))) return fail('Enter a 10-digit mobile number.', $('#phone'));
  if (!$('#date').validity.valid) return fail('Choose today or a later date.', $('#date'));
  button.disabled = true; button.textContent = 'Sending…';
  try {
    const res = await fetch('/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(out.error || 'Booking could not be saved. Try again in a minute.');
    $('#ref').textContent = out.booking_no; $('#doneTel').textContent = data.phone;
    form.reset(); autoNote = ''; form.hidden = true; $('#done').hidden = false; $('#done').focus();
  } catch (err) {
    fail(err instanceof TypeError ? 'Can’t reach the workshop system. Check your connection and try again.' : err.message);
  } finally { button.disabled = false; button.textContent = 'Request booking'; }
});
$('#again').addEventListener('click', () => { resetDone(); $('#name').focus(); });

/* Contact details from site-config.js. Empty ones stay hidden. */
const site = window.SITE || {}, contact = $('#contact');
function addContact(term, text, href) {
  const dd = el('dd');
  if (href) { const a = el('a', '', text); a.href = href; dd.append(a); } else dd.textContent = text;
  const row = el('div'); row.append(el('dt', '', term), dd); contact.append(row); contact.hidden = false;
}
if (site.phone) addContact('Call', site.phone, 'tel:' + site.phone.replace(/[^\d+]/g, ''));
if (site.whatsapp) addContact('WhatsApp', 'Message us', 'https://wa.me/' + site.whatsapp.replace(/\D/g, ''));
if (site.address) addContact('Workshop', site.address, site.mapUrl);
if (site.hours) addContact('Open', site.hours);

/* Films: play only what is on screen, and respect the visitor's motion settings. */
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let paused = calm.matches;
const films = [...document.querySelectorAll('video.film')], onScreen = new Set();
function playFilms() { films.forEach(v => !paused && onScreen.has(v) ? v.play().catch(() => {}) : v.pause()); }
const filmWatch = new IntersectionObserver(es => { es.forEach(e => onScreen[e.isIntersecting ? 'add' : 'delete'](e.target)); playFilms(); }, { rootMargin: '100px' });
films.forEach(v => filmWatch.observe(v));
function setPaused(value) { paused = value; $('#motion').textContent = paused ? 'Play motion' : 'Pause motion'; playFilms(); }
$('#motion').removeAttribute('aria-pressed');
$('#motion').addEventListener('click', () => setPaused(!paused));
calm.addEventListener('change', e => setPaused(e.matches));
setPaused(paused);

/* Checks: scroll position picks the photo and adds a slow push-in. */
const checks = $('#checks'), stage = $('.stage'), slides = [...document.querySelectorAll('.slide')], header = $('.site-head');
function onScroll() {
  const box = checks.getBoundingClientRect();
  const at = Math.min(0.9999, Math.max(0, -box.top / (box.height - stage.offsetHeight))) * slides.length;
  slides.forEach((s, i) => {
    s.classList.toggle('on', i === Math.floor(at));
    s.style.setProperty('--zoom', calm.matches ? 1 : 1 + 0.08 * Math.min(1, Math.max(0, at - i)));
  });
  header.classList.toggle('dark', box.bottom > header.offsetHeight);
}
addEventListener('scroll', () => requestAnimationFrame(onScroll), { passive: true });
addEventListener('resize', onScroll);
onScroll();
