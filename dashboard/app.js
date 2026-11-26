// Token Radar dashboard: board, filters, sort and per-protocol detail.
// Data comes from window.TOKEN_RADAR_DATA (data.js, written by main.ts).
(function () {
  var DATA = window.TOKEN_RADAR_DATA || { rows: [], live: [], as_of: "", floor_usd: 0 };
  var rows = DATA.rows || [];
  var live = DATA.live || [];

  var $ = function (id) { return document.getElementById(id); };
  var state = { q: "", category: "", chain: "", status: "pre", sort: "rank" };

  function fmtUsd(v) {
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
    if (v >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    return "$" + Math.round(v);
  }
  function fmtPct(v) {
    if (v === null || v === undefined) return "n/a";
    return (v >= 0 ? "+" : "") + v.toFixed(1) + "%";
  }
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  // Fill filter dropdowns from the data itself.
  function fillSelect(el, values) {
    var cur = el.value;
    el.querySelectorAll("option:not([value=''])").forEach(function (o) { o.remove(); });
    values.forEach(function (v) {
      var o = document.createElement("option");
      o.value = v; o.textContent = v; el.appendChild(o);
    });
    el.value = cur;
  }
  fillSelect($("category"), Array.from(new Set(rows.map(function (r) { return r.category || "Uncategorised"; }))).sort());
  fillSelect($("chain"), Array.from(new Set(rows.flatMap(function (r) { return r.chains; }))).sort());

  // Header stats.
  var top = rows[0];
  $("stats").innerHTML =
    "<div class='stat'><b>" + rows.length + "</b><span>pre-token rows</span></div>" +
    "<div class='stat'><b>" + (DATA.watchlist_count || 0) + "</b><span>watchlist covered</span></div>" +
    "<div class='stat'><b>" + (top ? fmtUsd(top.implied_value_usd) : "—") + "</b><span>top implied value</span></div>" +
    "<div class='stat'><b>" + esc(DATA.as_of || "") + "</b><span>snapshot date</span></div>";
  $("asof").textContent = DATA.as_of || "";
  $("asof2").textContent = DATA.as_of || "";
  $("board-note").textContent = "Board: " + rows.length + " pre-token protocols (40 watchlist + 160 below the $50M floor, largest TVL first), ranked by implied value. “Records no token” means the snapshot lists no CoinGecko id and no symbol.";

  function visibleRows() {
    var list = rows.slice();
    if (state.status === "live") return [];
    if (state.q) {
      var q = state.q.toLowerCase();
      list = list.filter(function (r) { return r.name.toLowerCase().includes(q) || r.slug.includes(q); });
    }
    if (state.category) list = list.filter(function (r) { return (r.category || "Uncategorised") === state.category; });
    if (state.chain) list = list.filter(function (r) { return r.chains.includes(state.chain); });
    var key = state.sort;
    list.sort(function (a, b) {
      if (key === "tvl") return b.tvl_usd - a.tvl_usd;
      if (key === "change") return (b.change_7d || 0) - (a.change_7d || 0);
      if (key === "age") return b.age_days - a.age_days;
      if (key === "name") return a.name.localeCompare(b.name);
      return a.rank - b.rank;
    });
    return list;
  }

  function renderBoard() {
    var list = visibleRows();
    var tb = $("rows");
    if (!list.length) {
      tb.innerHTML = "<tr><td colspan='9'>No pre-token protocol matches these filters.</td></tr>";
    } else {
      tb.innerHTML = list.map(function (r) {
        var ch = r.change_7d === null ? "n/a" : "<span class='" + (r.change_7d >= 0 ? "up" : "down") + "'>" + fmtPct(r.change_7d) + "</span>";
        return "<tr data-slug='" + esc(r.slug) + "'>" +
          "<td class='num'>" + r.rank + "</td>" +
          "<td><strong>" + esc(r.name) + "</strong>" + (r.is_watchlist ? "<span class='pill watch'>watchlist</span>" : "") + "<br><span class='muted'>" + esc(r.slug) + "</span></td>" +
          "<td>" + esc(r.category || "—") + "</td>" +
          "<td>" + esc(r.chains.slice(0, 3).join(", ")) + (r.chains.length > 3 ? " +" + (r.chains.length - 3) : "") + "</td>" +
          "<td class='num'>" + fmtUsd(r.tvl_usd) + "</td>" +
          "<td class='num'>" + ch + "</td>" +
          "<td class='num'>" + r.age_days + "d</td>" +
          "<td class='num implied'>" + fmtUsd(r.implied_value_usd) + "</td>" +
          "<td><span class='pill'>records no token</span></td></tr>";
      }).join("");
    }
    $("count").textContent = list.length + " of " + rows.length + " shown";
    tb.querySelectorAll("tr[data-slug]").forEach(function (tr) {
      tr.addEventListener("click", function () { location.hash = "#/protocol/" + tr.getAttribute("data-slug"); });
    });
  }

  function renderLive() {
    $("live-rows").innerHTML = live.map(function (r) {
      return "<tr><td><strong>" + esc(r.name) + "</strong><br><span class='muted'>" + esc(r.slug) + "</span></td>" +
        "<td>" + esc(r.category || "—") + "</td>" +
        "<td class='num'>" + fmtUsd(r.tvl_usd) + "</td>" +
        "<td class='num'>" + fmtUsd(r.mcap_usd) + "</td>" +
        "<td class='num'>" + r.mcap_tvl_ratio.toFixed(2) + "&times;</td></tr>";
    }).join("");
    $("live-panel").style.display = state.status === "pre" ? "none" : "";
  }

  function renderDetail(slug) {
    var box = $("detail");
    var r = rows.find(function (x) { return x.slug === slug; });
    var l = !r && live.find(function (x) { return x.slug === slug; });
    if (!r && !l) {
      box.innerHTML = "<p class='detail-empty'>Click a row to see one protocol's implied value, model breakdown and farm plan.</p>";
      return;
    }
    if (l) {
      box.innerHTML = "<h2>" + esc(l.name) + "</h2><p class='sub'>" + esc(l.slug) + " &middot; " + esc(l.category || "Uncategorised") + " &middot; " + esc(l.chains.join(", ")) + "</p>" +
        "<div class='detail-grid'>" +
        "<div class='fact'><b>" + fmtUsd(l.tvl_usd) + "</b><span>TVL</span></div>" +
        "<div class='fact'><b>" + fmtUsd(l.mcap_usd) + "</b><span>Market cap (live token)</span></div>" +
        "<div class='fact'><b>" + l.mcap_tvl_ratio.toFixed(2) + "&times;</b><span>Mcap / TVL</span></div>" +
        "<div class='fact'><b>" + fmtPct(l.change_7d) + "</b><span>7-day TVL change</span></div></div>" +
        "<p class='muted'>This protocol already trades a token, so it is shown here only as a comparison — it never enters the pre-token board.</p>";
      return;
    }
    var m = r.model;
    box.innerHTML = "<h2>#" + r.rank + " &middot; " + esc(r.name) + "</h2>" +
      "<p class='sub'>" + esc(r.slug) + " &middot; " + esc(r.category || "Uncategorised") + " &middot; " + esc(r.chains.join(", ")) + (r.is_watchlist ? " &middot; watchlist" : "") + "</p>" +
      "<div class='detail-grid'>" +
      "<div class='fact'><b>" + fmtUsd(r.implied_value_usd) + "</b><span>Implied value</span></div>" +
      "<div class='fact'><b>" + fmtUsd(r.tvl_usd) + "</b><span>TVL</span></div>" +
      "<div class='fact'><b>" + fmtPct(r.change_7d) + "</b><span>7-day TVL change</span></div>" +
      "<div class='fact'><b>" + r.age_days + " days</b><span>Listed, records no token</span></div>" +
      "<div class='fact'><b>" + r.multiple.toFixed(2) + "&times;</b><span>Implied / TVL multiple</span></div></div>" +
      "<p class='model-line'>Model: base multiple <code>" + m.base_multiple.toFixed(2) + "&times;</code> &middot; momentum <code>" + m.momentum.toFixed(2) + "&times;</code> &middot; maturity <code>" + m.maturity.toFixed(2) + "&times;</code> &middot; diversification <code>" + m.diversification.toFixed(2) + "&times;</code> — all from this protocol's own snapshot figures.</p>" +
      "<h3>Farm plan — how to position before a launch</h3><ol>" +
      r.farm_steps.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("") + "</ol>";
    document.querySelectorAll("#rows tr").forEach(function (tr) {
      tr.classList.toggle("selected", tr.getAttribute("data-slug") === slug);
    });
  }

  function applyHash() {
    var h = location.hash || "";
    var m = h.match(/^#\/protocol\/([\w-]+)/);
    if (m) { renderDetail(m[1]); return; }
    var f = h.match(/^#\/filter\/?(.*)$/);
    if (f) {
      var p = new URLSearchParams(f[1]);
      if (p.get("q")) { state.q = p.get("q"); $("q").value = state.q; }
      if (p.get("category")) { state.category = p.get("category"); $("category").value = state.category; }
      if (p.get("chain")) { state.chain = p.get("chain"); $("chain").value = state.chain; }
      if (p.get("status")) { state.status = p.get("status"); $("status").value = state.status; }
      if (p.get("sort")) { state.sort = p.get("sort"); $("sort").value = state.sort; }
      renderBoard(); renderLive(); renderDetail("");
      return;
    }
    renderDetail("");
  }

  $("q").addEventListener("input", function () { state.q = $("q").value; renderBoard(); });
  $("category").addEventListener("change", function () { state.category = $("category").value; renderBoard(); });
  $("chain").addEventListener("change", function () { state.chain = $("chain").value; renderBoard(); });
  $("status").addEventListener("change", function () { state.status = $("status").value; renderBoard(); renderLive(); });
  $("sort").addEventListener("change", function () { state.sort = $("sort").value; renderBoard(); });
  document.querySelectorAll("#board th[data-sort]").forEach(function (th) {
    th.addEventListener("click", function () {
      var k = th.getAttribute("data-sort");
      state.sort = k === "rank" ? "rank" : k;
      $("sort").value = state.sort === "name" ? "name" : state.sort;
      renderBoard();
    });
  });
  window.addEventListener("hashchange", applyHash);

  renderBoard();
  renderLive();
  applyHash();
})();
