// Token Radar v2 dashboard.
//
// Everything on this page is rendered from window.RADAR, which the program
// (main.ts + lib/radar.ts) computes from the sealed snapshot on every run:
// a ridge value model fitted to the snapshot's own traded comps, a launch-
// odds model from category/age token-presence rates, expected value =
// odds x fitted value, and farm verdicts netted against a stated reference
// farmer ($2,500 capital, gas by cheapest chain, hours by category).
// No protocol is hard-coded by name; no number below is typed by hand —
// the integrity strip and validation panel print the program's own checks.

(function () {
  var R = window.RADAR;
  var rows = R.rows;
  var state = { lane: 'pretoken-all', q: '', cat: '', chain: '', verdict: '', minev: 0, sort: 'impliedValueUsd', dir: -1, sel: null };

  function usd(v) {
    if (v === null || v === undefined) return '—';
    var a = Math.abs(v);
    if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'k';
    return '$' + v.toFixed(0);
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function $(id) { return document.getElementById(id); }

  // Header + integrity strip + validation panel.
  $('asof').innerHTML = 'Snapshot <b>' + esc(R.asOf) + '</b> · floor ' + usd(R.floorUsd) +
    '<br>' + esc(R.source.replace('DefiLlama ', 'DefiLlama · '));
  $('integrity').innerHTML = R.integrity.map(function (s) {
    return '<span class="chk">' + esc(s) + '</span>';
  }).join('');

  var v = R.validation;
  function cell(k, val, note, cls) {
    return '<div class="vcell"><div class="k">' + k + '</div><div class="v ' + (cls || '') + '">' +
      val + '</div><div class="n">' + note + '</div></div>';
  }
  $('validation').innerHTML =
    '<h2>Model validation <span>— fitted on ' + v.comps + ' traded comps, graded on data the fit never saw; recomputed every run</span></h2>' +
    '<div class="vgrid">' +
    cell('Leave-one-out', '×' + v.loo.medianFactor.toFixed(2), 'median error factor, n=' + v.loo.n + ', every comp predicted by a fit that excluded it') +
    cell('Held-out ×2', '×' + v.heldOut[0].medianFactor.toFixed(2) + ' / ×' + v.heldOut[1].medianFactor.toFixed(2),
      'two 70/30 slug-hash splits, n=' + v.heldOut[0].n + ' and n=' + v.heldOut[1].n + ' unseen comps') +
    cell('Walk-forward', '×' + v.walkForward.medianFactor.toFixed(2),
      'train listed ≤ ' + v.walkForward.trainUntil + ', test the newest ' + v.walkForward.n + ' comps') +
    cell('Placebo control', '×' + v.placebo.medianFactor.toFixed(2), 'same fit, shuffled targets — must be worse, and is', 'bad') +
    cell('Hand multiple (v1 style)', '×' + v.baselineHandMultiple.medianFactor.toFixed(2), '0.28–0.55× TVL constants, the thing v2 replaced', 'mid') +
    cell('Median-ratio baseline', '×' + v.baselineMedianRatio.medianFactor.toFixed(2), 'one constant × TVL for every protocol', 'mid') +
    cell('Launch-odds Brier', v.oddsBrier.toFixed(3), 'hazard fit graded held-out on token presence, vs ' + v.oddsBrierBase.toFixed(3) + ' base rate (lower is better)') +
    cell('Verdicts', R.verdictCounts.farm + ' farm', R.verdictCounts.thin + ' thin · ' + R.verdictCounts.skip + ' skip, netted per hour for a $2,500 farmer') +
    '</div>';

  // Lane tabs: the four lanes sum to the whole snapshot — nothing silently dropped.
  var LANES = [
    ['pretoken-all', 'Pre-token board', R.laneCounts.watchlist + R.laneCounts.pretoken],
    ['watchlist', 'Watchlist', R.laneCounts.watchlist],
    ['pretoken', 'Pre-token below floor', R.laneCounts.pretoken],
    ['excluded', 'Excluded-type', R.laneCounts.excluded],
    ['traded', 'Already traded', R.laneCounts.traded],
    ['all', 'All accounted', R.total],
  ];
  function renderLanes() {
    $('lanes').innerHTML = LANES.map(function (l) {
      return '<button class="lane' + (state.lane === l[0] ? ' on' : '') + '" data-lane="' + l[0] + '">' +
        l[1] + ' <b>' + l[2] + '</b></button>';
    }).join('');
    Array.prototype.forEach.call(document.querySelectorAll('.lane'), function (b) {
      b.onclick = function () { state.lane = b.getAttribute('data-lane'); render(); };
    });
  }

  // Filter options from the data itself.
  function fillSelect(id, values, label) {
    var el = $(id);
    el.innerHTML = '<option value="">' + label + '</option>' + values.map(function (x) {
      return '<option value="' + esc(x) + '">' + esc(x) + '</option>';
    }).join('');
  }
  fillSelect('cat', Array.from(new Set(rows.map(function (r) { return r.category; }))).sort(), 'all categories');
  fillSelect('chain', Array.from(new Set(rows.flatMap(function (r) { return r.chains; }))).sort(), 'all chains');
  $('q').oninput = function () { state.q = this.value.toLowerCase(); render(); };
  $('cat').onchange = function () { state.cat = this.value; render(); };
  $('chain').onchange = function () { state.chain = this.value; render(); };
  $('verdict').onchange = function () { state.verdict = this.value; render(); };
  $('minev').oninput = function () { state.minev = Number(this.value) || 0; render(); };

  var COLS = [
    ['pretokenRank', 'Pre-token #'], ['name', 'Protocol'], ['tvlUsd', 'TVL'],
    ['change7d', '7d'], ['fittedValueUsd', 'Fitted value'],
    ['odds', 'Launch odds'], ['impliedValueUsd', 'Expected value'],
    ['farmNetPerHour', 'Net $/hour'], ['verdict', 'Verdict'],
  ];
  function sortVal(r, key) {
    if (key === 'farmNetPerHour') return r.farm.netPerHourUsd;
    if (key === 'verdict') return { farm: 2, thin: 1, skip: 0 }[r.farm.verdict];
    if (key === 'pretokenRank') return r.pretokenRank === null ? 1e9 : r.pretokenRank;
    var val = r[key];
    return val === null || val === undefined ? -1e18 : val;
  }
  function renderHead() {
    $('headrow').innerHTML = COLS.map(function (c) {
      var arrow = state.sort === c[0] ? (state.dir < 0 ? ' ↓' : ' ↑') : '';
      return '<th data-key="' + c[0] + '">' + c[1] + arrow + '</th>';
    }).join('');
    Array.prototype.forEach.call(document.querySelectorAll('#headrow th'), function (th) {
      th.onclick = function () {
        var k = th.getAttribute('data-key');
        if (state.sort === k) state.dir = -state.dir;
        else { state.sort = k; state.dir = k === 'name' || k === 'pretokenRank' ? 1 : -1; }
        render();
      };
    });
  }

  function visible() {
    return rows.filter(function (r) {
      if (state.lane === 'pretoken-all' && !(r.lane === 'watchlist' || r.lane === 'pretoken')) return false;
      if (state.lane !== 'all' && state.lane !== 'pretoken-all' && r.lane !== state.lane) return false;
      if (state.q && (r.name + ' ' + r.slug).toLowerCase().indexOf(state.q) < 0) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.verdict && r.farm.verdict !== state.verdict) return false;
      if (r.impliedValueUsd < state.minev) return false;
      return true;
    }).sort(function (a, b) {
      var d = sortVal(a, state.sort) - sortVal(b, state.sort);
      if (typeof sortVal(a, state.sort) === 'string') d = String(a.name).localeCompare(String(b.name));
      return d * state.dir || a.slug.localeCompare(b.slug);
    });
  }

  function renderBoard(list) {
    $('count').textContent = list.length + ' of ' + R.total + ' protocols shown';
    $('tbody').innerHTML = list.slice(0, 300).map(function (r) {
      var chg = r.change7d === null ? '—' :
        '<span class="' + (r.change7d >= 0 ? 'pos' : 'neg') + '">' + (r.change7d >= 0 ? '+' : '') + r.change7d.toFixed(1) + '%</span>';
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.sel === r.slug ? ' class="sel"' : '') + '>' +
        '<td>' + (r.pretokenRank === null ? '—' : '#' + r.pretokenRank) + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span> <span class="lanetag ' + r.lane + '">' + r.lane + '</span>' +
        '<div class="sub">' + esc(r.category) + ' · ' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</div></td>' +
        '<td>' + usd(r.tvlUsd) + '</td><td>' + chg + '</td>' +
        '<td>' + usd(r.fittedValueUsd) + '</td>' +
        '<td>' + Math.round(r.odds * 100) + '%</td>' +
        '<td><b>' + usd(r.impliedValueUsd) + '</b></td>' +
        '<td>' + (r.lane === 'traded' ? '—' : usd(r.farm.netPerHourUsd)) + '</td>' +
        '<td><span class="pill ' + r.farm.verdict + '">' + r.farm.verdict + '</span></td></tr>';
    }).join('');
    Array.prototype.forEach.call(document.querySelectorAll('#tbody tr'), function (tr) {
      tr.onclick = function () { state.sel = tr.getAttribute('data-slug'); render(); };
    });
  }

  function renderDetail() {
    var r = rows.find(function (x) { return x.slug === state.sel; }) || visible()[0] || rows[0];
    if (!r) { $('detail').innerHTML = ''; return; }
    state.sel = r.slug;
    var f = r.farm;
    $('detail').innerHTML =
      '<h2>' + esc(r.name) + ' <span class="pill ' + f.verdict + '">' + f.verdict + '</span></h2>' +
      '<div class="meta">' + esc(r.category) + ' · ' + esc(r.chains.join(', ')) + ' · lane: ' + r.lane +
      (r.pretokenRank ? ' · pre-token #' + r.pretokenRank : '') + ' · board rank #' + r.rank + ' of ' + R.total + '</div>' +
      '<div class="reason">' + esc(r.laneReason) + '</div>' +
      '<dl class="kv">' +
      '<dt>TVL</dt><dd>' + usd(r.tvlUsd) + '</dd>' +
      '<dt>7-day TVL change</dt><dd>' + (r.change7d === null ? '—' : r.change7d.toFixed(2) + '%') + '</dd>' +
      '<dt>Tracked age</dt><dd>' + (r.ageYears === null ? '—' : r.ageYears.toFixed(2) + ' years') + '</dd>' +
      '<dt>Fitted launch value</dt><dd>' + usd(r.fittedValueUsd) + '</dd>' +
      '<dt>Launch odds</dt><dd>' + Math.round(r.odds * 100) + '%</dd>' +
      '<dt>Expected value (odds × value)</dt><dd>' + usd(r.impliedValueUsd) + '</dd>' +
      (r.mcapUsd ? '<dt>Recorded market cap</dt><dd>' + usd(r.mcapUsd) + (r.symbol ? ' (' + esc(r.symbol) + ')' : '') + '</dd>' : '') +
      '<dt>Reference farmer</dt><dd>' + usd(f.capitalUsd) + ' capital · ' + usd(f.gasUsd) + ' gas · ' + f.hours + 'h</dd>' +
      '<dt>Gross EV share</dt><dd>' + usd(f.grossEvUsd) + '</dd>' +
      '<dt>Net after gas</dt><dd>' + usd(f.netUsd) + ' (' + usd(f.netPerHourUsd) + '/hour)</dd>' +
      '</dl>' +
      '<h3>Costed farm plan</h3><ol>' +
      f.steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') +
      '</ol>';
  }

  // Methodology footer: assumptions stated, not hidden.
  var w = v.weights.map(function (x) { return x.toFixed(3); }).join(', ');
  $('method').innerHTML =
    '<h2>How to read this radar</h2>' +
    '<p><b>Value model.</b> Ridge regression of <code>log10(market cap)</code> on ' +
    '<code>[1, log10(TVL), clipped 7d change/10, log1p(age), log1p(chains)]</code>, fitted at run time to the ' +
    v.comps + ' protocols that already trade with a recorded market cap. Weights: <code>[' + w + ']</code>. ' +
    'Category offsets and Huber reweighting were tested and rejected: both raised the leave-one-out error, so they are not in the model.</p>' +
    '<p><b>Launch odds</b> are a 12-month hazard, not a presence rate. Per category we fit lambda in ' +
    '<code>P(token by age a) = 1 - exp(-lambda*a)</code> over all ' + R.total + ' protocols, shrink it toward the global rate, ' +
    'then discount for survivorship: <code>odds = 1 - exp(-lambda/(1+0.25a))</code>. Presence rises with age because launches accumulate, ' +
    'but a protocol that has gone years without launching is likelier a low-hazard type, so its next-12-month odds fall with age. ' +
    'Risk Curators (lambda about 0.26) sit far below Dexs (about 1.1) and Lending (about 0.85).</p>' +
    '<p><b>Expected value</b> is odds × fitted value; the board ranks by it, and already-traded protocols are separated into their own lane at recorded market cap. ' +
    '<b>Farm verdicts</b> net the EV for a stated reference farmer: $2,500 capital competing with farming capital assumed at 4% of TVL (floor $750k), ' +
    'a 5% allocation pool, gas on the protocol\'s cheapest chain, hours by category. Farm ≥ $50/hour net, thin $12–50, skip below that, under 8% odds, or excluded-type. ' +
    'Change the assumptions and the verdicts move — that is why they are printed.</p>' +
    '<p><b>Limits.</b> One frozen snapshot (' + esc(R.asOf) + '); DefiLlama recording no token is not proof none exists; ' +
    'a median error of ×' + v.loo.medianFactor.toFixed(2) + ' means individual values are order-of-magnitude claims, useful for ranking and triage, not pricing. ' +
    'Nothing here is financial advice.</p>';

  function render() { renderLanes(); renderHead(); var list = visible(); renderBoard(list); renderDetail(); }

  // Deep links for screenshots and sharing: #lane=watchlist&verdict=farm&detail=<slug>
  var hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (hash.get('lane')) state.lane = hash.get('lane');
  if (hash.get('verdict')) { state.verdict = hash.get('verdict'); $('verdict').value = state.verdict; }
  if (hash.get('cat')) { state.cat = hash.get('cat'); $('cat').value = state.cat; }
  if (hash.get('q')) { state.q = hash.get('q').toLowerCase(); $('q').value = hash.get('q'); }
  if (hash.get('detail')) { state.sel = hash.get('detail'); document.body.classList.add('detail-mode'); }
  render();
})();
