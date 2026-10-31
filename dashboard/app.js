/* global supabase */
const cfg = window.SMOKE_CONFIG;
const loadingEl = document.getElementById("loading");

if (!window.supabase || !cfg?.supabaseUrl || !cfg?.supabaseAnonKey) {
  loadingEl.textContent =
    "Geen config of Supabase-library geladen. Controleer config.js (URL + anon key).";
  throw new Error("Missing config/library");
}

const db = supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);

const el = (id) => document.getElementById(id);
const show = (id, on = true) => el(id).toggleAttribute("hidden", !on);

let currentSession = null;
let runsCache = [];
let checksByRun = {};
let selectedRunId = null;

function setUI(session) {
  currentSession = session;
  show("login", !session);
  show("dashboard", !!session);
  show("logout", !!session);
  show("loading", false);
}

el("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  el("login-error").textContent = "";
  const { error } = await db.auth.signInWithPassword({
    email: el("email").value,
    password: el("password").value,
  });
  if (error) el("login-error").textContent = error.message;
});

el("logout").addEventListener("click", () => db.auth.signOut());

// Geen awaited Supabase-calls binnen onAuthStateChange (lock-deadlock); load buiten de callback.
db.auth.onAuthStateChange((_event, session) => {
  setUI(session);
  if (session) setTimeout(() => loadData(), 0);
});
db.auth.getSession().then(({ data }) => {
  setUI(data.session);
  if (data.session) loadData();
});

// Auto-verversen elke 20s zolang ingelogd.
setInterval(() => {
  if (currentSession) loadData();
}, 20000);

// Terug in de app (PWA of tab): meteen verversen i.p.v. wachten op de timer.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && currentSession) loadData();
});

el("recent").addEventListener("click", async (e) => {
  const tr = e.target.closest("[data-run]");
  if (!tr) return;
  selectedRunId = tr.getAttribute("data-run");
  renderRecent();
  await renderDetails();
  // Op een smal scherm staan de details onder de lijst: scroll er naartoe.
  if (window.matchMedia("(max-width: 720px)").matches) {
    el("details-title").scrollIntoView({ behavior: "smooth", block: "start" });
  }
});

// Open/dicht-keuze per site onthouden, zodat het auto-verversen die niet terugzet.
const openState = {};
el("sites").addEventListener("click", (e) => {
  const summary = e.target.closest("summary");
  if (!summary) return;
  const card = summary.parentElement;
  // <details> klapt pas ná de klik open of dicht.
  setTimeout(async () => {
    openState[card.dataset.slug] = card.open;
    if (card.open && card.dataset.unloaded) {
      delete card.dataset.unloaded;
      const list = (checksByRun[selectedRunId] ?? []).filter((c) => c.site_slug === card.dataset.slug);
      card.querySelector("tbody").innerHTML = await rowsHtml(list);
    }
  });
});

async function loadData() {
  const { data: runs } = await db
    .from("runs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(25);
  runsCache = runs ?? [];

  if (runsCache.length === 0) {
    el("meta").textContent = "";
    el("run-info").textContent = "";
    el("recent").innerHTML = `<p class="muted">Nog geen runs.</p>`;
    el("sites").innerHTML = "";
    return;
  }

  const { data: checks } = await db
    .from("checks")
    .select("*")
    .in(
      "run_id",
      runsCache.map((r) => r.id),
    );
  checksByRun = {};
  for (const c of checks ?? []) (checksByRun[c.run_id] ??= []).push(c);

  if (!selectedRunId || !runsCache.some((r) => r.id === selectedRunId)) {
    selectedRunId = runsCache[0].id;
  }

  el("meta").innerHTML = `Laatste update: <strong>${new Date().toLocaleTimeString("nl-NL")}</strong> · ververst automatisch`;
  renderRecent();
  await renderDetails();
}

function runSummary(checks) {
  const failed = checks.filter((c) => c.status === "fail").length;
  const warned = checks.filter((c) => rowLevel(c) === "warn").length;
  const level = failed > 0 ? "bad" : warned > 0 ? "warn" : "good";
  const label = failed > 0 ? `${failed} fail` : warned > 0 ? `${warned} let op` : "OK";
  return { level, label };
}

const fmtWhen = (iso) =>
  new Date(iso).toLocaleString("nl-NL", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

// Bij veel sites (een volledige run) alleen de eerste twee + aantal tonen.
function sitesLabel(slugs) {
  if (slugs.length === 0) return "—";
  return slugs.length <= 3 ? slugs.join(", ") : `${slugs.slice(0, 2).join(", ")} +${slugs.length - 2}`;
}

function renderRecent() {
  const rows = runsCache
    .map((r) => {
      const checks = checksByRun[r.id] ?? [];
      const slugs = [...new Set(checks.map((c) => c.site_slug))];
      const s = runSummary(checks);
      return `<tr data-run="${r.id}" class="recent-row ${r.id === selectedRunId ? "sel" : ""}">
        <td class="r-when">${fmtWhen(r.created_at)}</td>
        <td class="r-sites" title="${escapeHtml(slugs.join(", "))}">${escapeHtml(sitesLabel(slugs))}</td>
        <td class="r-mode"><span class="mode">${escapeHtml(r.mode ?? "test")}</span></td>
        <td class="r-status"><span class="pill ${s.level}">${s.label}</span></td>
      </tr>`;
    })
    .join("");
  el("recent").innerHTML =
    `<table class="recent"><thead><tr><th>Tijd</th><th>Site</th><th>Type</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>`;
}

async function renderDetails() {
  const run = runsCache.find((r) => r.id === selectedRunId);
  const checks = checksByRun[selectedRunId] ?? [];
  const bySite = {};
  for (const c of checks) (bySite[c.site_slug] ??= []).push(c);

  // Problemen bovenaan: fail, dan let op, dan OK.
  const rank = { bad: 0, warn: 1, good: 2 };
  const sites = Object.entries(bySite)
    .map(([slug, list]) => ({ slug, list, ...runSummary(list) }))
    .sort((a, b) => rank[a.level] - rank[b.level] || a.slug.localeCompare(b.slug));

  if (run) {
    const failed = checks.filter((c) => c.status === "fail").length;
    const warned = checks.filter((c) => rowLevel(c) === "warn").length;
    const parts = [fmtWhen(run.created_at), run.mode ?? "test", `${checks.length} pagina's`, `${sites.length} sites`];
    if (failed) parts.push(`<strong class="bad">${failed} fail</strong>`);
    if (warned) parts.push(`<strong class="txt-warn">${warned} let op</strong>`);
    if (!failed && !warned) parts.push(`<strong class="good">alles OK</strong>`);
    el("run-info").innerHTML = parts.join(" · ");
  }

  const cards = await Promise.all(sites.map(siteCard));
  el("sites").innerHTML = cards.join("") || `<p class="muted">Geen details.</p>`;
}

function rowLevel(c) {
  if (c.status === "fail") return "fail";
  if ((c.deviations ?? []).length > 0) return "warn";
  return "pass";
}

// Rijen van één site. Haalt per screenshot een signed URL op, dus alleen
// aanroepen voor kaarten die open staan.
async function rowsHtml(checks) {
  const rows = await Promise.all(
    checks.map(async (c) => {
      let img = "";
      if (c.screenshot_key) {
        const { data } = await db.storage
          .from("screenshots")
          .createSignedUrl(c.screenshot_key, 600);
        if (data?.signedUrl) img = `<a href="${data.signedUrl}" target="_blank">screenshot</a>`;
      }
      const lvl = rowLevel(c);
      const icon = lvl === "fail" ? "✗" : lvl === "warn" ? "!" : "✓";
      const msg = (c.messages ?? []).join("; ");
      return `<tr class="${lvl}">
        <td class="c-icon">${icon}</td>
        <td class="c-name">${escapeHtml(c.name ?? c.path)}</td>
        <td class="c-http">${c.http_status ?? "-"}</td>
        <td class="c-msg">${escapeHtml(msg)}</td>
        <td class="c-shot">${img}</td>
      </tr>`;
    }),
  );
  return rows.join("");
}

// Sites met problemen staan standaard open, sites die OK zijn dicht.
async function siteCard({ slug, list, level, label }) {
  const isOpen = openState[slug] ?? level !== "good";
  const rows = isOpen ? await rowsHtml(list) : "";
  const n = list.length;
  return `<details class="card site ${level}" data-slug="${escapeHtml(slug)}"${isOpen ? " open" : ' data-unloaded="1"'}>
    <summary>
      <h3>${escapeHtml(slug)} <span class="badge">${label}</span></h3>
      <span class="sub">${n} pagina${n === 1 ? "" : "'s"}</span>
    </summary>
    <div class="rows"><table><tbody>${rows}</tbody></table></div>
  </details>`;
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (m) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m],
  );
}
