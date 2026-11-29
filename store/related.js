// "Goes well with": links between departments that share a topic, never a menu of every department.
// Usage: <div data-related data-dept="make" data-tags="barcelona,travel"></div><script src=".../store/related.js" defer></script>
// The page names its own department and topics; this script shows at most 3 items from OTHER departments
// that share at least one topic, best match first. No shared topic, no block: a tee page never shows a
// random architecture book, but a Sagrada Família tee can meet a book on how the Sagrada Família is built.
(function () {
  var me = document.currentScript;
  var base = me ? me.src.replace(/[^/]*$/, '') : 'store/';
  var hosts = [].slice.call(document.querySelectorAll('[data-related]'));
  if (!hosts.length) return;
  fetch(base + 'catalog.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(function (cat) {
    var depts = {}; cat.departments.forEach(function (d) { depts[d.id] = d; });
    hosts.forEach(function (host) {
      var dept = host.dataset.dept || '', tags = (host.dataset.tags || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      var self = host.dataset.item || '';
      var scored = cat.items.filter(function (it) {
        return it.dept !== dept && it.id !== self && depts[it.dept] && depts[it.dept].status !== 'soon';
      }).map(function (it) {
        var shared = it.tags.filter(function (t) { return tags.indexOf(t) >= 0; });
        return { it: it, n: shared.length, shared: shared };
      }).filter(function (x) { return x.n > 0; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 3);
      if (!scored.length) { host.hidden = true; return; }
      var url = function (u) { return /^https?:|^\//.test(u) ? u : base + u; };
      host.innerHTML = '<h2 class="rel-h">' + (host.dataset.title || 'Goes well with') + '</h2><div class="rel-row">' + scored.map(function (x) {
        var it = x.it, d = depts[it.dept];
        return '<a class="rel" href="' + url(it.url) + '"><span class="rel-d">' + esc(d.name) + '</span><b>' + esc(it.title) + '</b>' +
          (it.sub ? '<small>' + esc(it.sub) + '</small>' : '') + '</a>';
      }).join('') + '</div>';
      host.hidden = false;
    });
  }).catch(function () { hosts.forEach(function (h) { h.hidden = true; }); });
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  if (!document.getElementById('rel-css')) {
    var st = document.createElement('style'); st.id = 'rel-css';
    st.textContent = '[data-related]{max-width:1100px;margin:40px auto;padding:0 16px}.rel-h{font-size:1.1rem;margin:0 0 12px}.rel-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}' +
      '.rel{display:flex;flex-direction:column;gap:4px;padding:14px 16px;border-radius:16px;background:#F5F5F2;color:#1A1A1A;text-decoration:none;border:1.5px solid transparent}.rel:hover{border-color:#1A1A1A}' +
      '.rel-d{font-size:.72rem;font-weight:800;text-transform:uppercase;letter-spacing:.06em;color:#8A5A00}.rel small{color:#4D4D4D}';
    document.head.appendChild(st);
  }
})();
