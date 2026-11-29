(function () {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inr = n => '₹' + Math.round(n || 0).toLocaleString('en-IN');

  // Auto-submit filters
  $$('[data-autosubmit]').forEach(el => el.addEventListener('change', () => el.form && el.form.submit()));

  // Confirm dangerous forms
  $$('form[data-confirm]').forEach(f => f.addEventListener('submit', e => {
    if (!window.confirm(f.dataset.confirm)) e.preventDefault();
  }));

  // Prevent double submits (e.g. saving a payment twice)
  $$('form').forEach(f => f.addEventListener('submit', e => {
    if (e.defaultPrevented) return;
    $$('[data-once]', f).forEach(b => { b.disabled = true; b.dataset.label = b.textContent; b.textContent = 'Saving…'; });
  }));

  // Student search filter (list page): submit after typing pauses
  const listSearch = $('#studentFilter input[name=q]');
  if (listSearch) {
    let t;
    listSearch.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => listSearch.form.submit(), 500); });
    const v = listSearch.value; listSearch.focus(); listSearch.setSelectionRange(v.length, v.length);
  }

  // Quick-collect search
  const search = $('#studentSearch');
  if (search) {
    const out = $('#searchResults'), hint = $('#searchHint');
    let timer, seq = 0;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = search.value.trim();
        const my = ++seq;
        if (!q) { out.innerHTML = ''; hint.textContent = 'Start typing to find a student.'; return; }
        try {
          const res = await fetch('/api/students?q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' } });
          const rows = await res.json();
          if (my !== seq) return;
          hint.textContent = rows.length ? '' : 'No matching active students.';
          out.innerHTML = rows.map(s => `
            <li><a class="row" href="/collect?student=${s.id}">
              <span class="avatar">${esc(s.name.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase())}</span>
              <span class="grow"><span class="title">${esc(s.name)}</span><span class="meta">${esc(s.roll_no)} · Class ${esc(s.batch)}</span></span>
              ${s.pending > 0 ? `<span class="amt due">${inr(s.pending)}</span>` : '<span class="badge ok">Paid</span>'}
            </a></li>`).join('');
        } catch (e) { hint.textContent = 'Could not search. Check your connection.'; }
      }, 200);
    });
  }

  // Amount quick chips
  const amount = $('#amount');
  $$('[data-amount]').forEach(b => b.addEventListener('click', () => {
    amount.value = b.dataset.amount;
    $$('[data-amount]').forEach(x => x.classList.toggle('on', x === b));
  }));

  // Report date presets
  const rf = $('#reportFilter');
  if (rf) {
    $$('[data-preset]', rf).forEach(b => b.addEventListener('click', () => {
      $('#presetInput').value = b.dataset.preset;
      if (b.dataset.preset === 'custom') {
        $$('[data-preset]', rf).forEach(x => x.classList.toggle('on', x === b));
        $$('[data-custom]', rf).forEach(x => x.classList.remove('hide'));
      } else {
        rf.submit();
      }
    }));
  }

  // Attendance counters
  const att = $('#attForm');
  if (att) {
    const update = () => {
      const boxes = $$('input[name=absent]', att);
      const abs = boxes.filter(b => b.checked).length;
      if ($('#absentCount')) { $('#absentCount').textContent = abs; $('#presentCount').textContent = boxes.length - abs; }
    };
    att.addEventListener('change', update);
  }

  // Marks: absent disables score box
  $$('[data-absent-for]').forEach(cb => {
    const inp = document.getElementById(cb.dataset.absentFor);
    const sync = () => { inp.disabled = cb.checked; if (cb.checked) inp.value = ''; };
    cb.addEventListener('change', sync); sync();
  });
  // Disabled inputs are not submitted; re-enable just before submit so the server sees the field.
  $$('form').forEach(f => f.addEventListener('submit', () => $$('input[type=number][disabled]', f).forEach(i => { i.disabled = false; })));

  // Hide class picker for admins on the user form
  const roleRadios = $$('input[name=role]');
  if (roleRadios.length && $('[data-teacher-only]')) {
    const sync = () => $('[data-teacher-only]').classList.toggle('hide', $('input[name=role]:checked').value !== 'teacher');
    roleRadios.forEach(r => r.addEventListener('change', sync)); sync();
  }

  // Share receipt (PDF via Web Share API on phones, else WhatsApp text, else download)
  $$('[data-share-pdf]').forEach(btn => btn.addEventListener('click', async () => {
    const url = btn.dataset.sharePdf, text = btn.dataset.shareText, wa = btn.dataset.wa;
    try {
      if (navigator.canShare) {
        const blob = await (await fetch(url)).blob();
        const file = new File([blob], btn.dataset.shareName, { type: 'application/pdf' });
        if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], text }); return; }
      }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    if (wa) window.open('https://wa.me/' + wa + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
    else window.location.href = url;
  }));

  // Tabs (student page)
  const tabs = $$('[data-tab]');
  if (tabs.length) {
    const show = name => {
      tabs.forEach(t => t.classList.toggle('on', t.dataset.tab === name));
      $$('[data-panel]').forEach(p => p.classList.toggle('hide', p.dataset.panel !== name));
    };
    tabs.forEach(t => t.addEventListener('click', e => { e.preventDefault(); show(t.dataset.tab); history.replaceState(null, '', '#' + t.dataset.tab); }));
    const h = location.hash.slice(1);
    if (tabs.some(t => t.dataset.tab === h)) show(h);
  }

  // Charts (Chart.js is loaded with defer before this script on pages that need it)
  window.addEventListener('load', () => {
    if (!window.Chart) return;
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.color = '#6b7280';
    const coll = $('#collData');
    if (coll) {
      const d = JSON.parse(coll.textContent);
      new Chart($('#collChart'), {
        type: 'bar',
        data: { labels: d.map(x => x.label), datasets: [{ data: d.map(x => x.value), backgroundColor: d.map((x, i) => i === d.length - 1 ? '#0f766e' : '#99d5cc'), borderRadius: 6, maxBarThickness: 42 }] },
        options: {
          maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => inr(c.parsed.y) } } },
          scales: { y: { beginAtZero: true, grid: { color: '#f1f5f9' }, ticks: { callback: v => v >= 1000 ? '₹' + v / 1000 + 'k' : '₹' + v } }, x: { grid: { display: false } } },
        },
      });
    }
    const md = $('#marksData');
    if (md) {
      const d = JSON.parse(md.textContent);
      new Chart($('#marksChart'), {
        type: 'line',
        data: {
          labels: d.map(x => x.label),
          datasets: [
            { label: 'You', data: d.map(x => x.pct), borderColor: '#0f766e', backgroundColor: '#0f766e', tension: .3 },
            { label: 'Class average', data: d.map(x => x.avg), borderColor: '#cbd5e1', backgroundColor: '#cbd5e1', borderDash: [5, 4], tension: .3 },
          ],
        },
        options: {
          maintainAspectRatio: false,
          plugins: { tooltip: { callbacks: { title: i => d[i[0].dataIndex].label + ' · ' + d[i[0].dataIndex].subject, label: c => c.dataset.label + ': ' + c.parsed.y + '%' } } },
          scales: { y: { min: 0, max: 100, ticks: { callback: v => v + '%' }, grid: { color: '#f1f5f9' } }, x: { grid: { display: false } } },
        },
      });
    }
  });

  // Installable app (PWA)
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
