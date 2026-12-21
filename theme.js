// Shared by every page. Loaded first inside <body>, so the saved theme is applied before anything paints.
// Also: theme switching, modal windows, confirm/alert dialogs, API calls, charts and small helpers.

const THEME_NAMES = { lightblue: "Light blue", dark: "Dark", light: "Light" };
const savedTheme = localStorage.getItem("qa_dashboard_theme");
document.body.className = `${Object.hasOwn(THEME_NAMES, savedTheme) ? savedTheme : "lightblue"}-theme`;

// The theme button names the current theme and cycles to the next; onChange redraws what reads theme colors
function setupThemeToggle(onChange) {
    const btn = document.getElementById("theme-toggle");
    const keys = Object.keys(THEME_NAMES);
    const current = () => keys.find(k => document.body.classList.contains(`${k}-theme`));
    const next = theme => keys[(keys.indexOf(theme) + 1) % keys.length];
    const label = () => {
        btn.querySelector("span").textContent = `Theme: ${THEME_NAMES[current()]}`;
        btn.setAttribute("aria-label", `Theme: ${THEME_NAMES[current()]}. Switch to ${THEME_NAMES[next(current())]}`);
    };
    label();
    btn.onclick = () => {
        const now = current();
        document.body.classList.replace(`${now}-theme`, `${next(now)}-theme`); // keeps "read-only"
        localStorage.setItem("qa_dashboard_theme", next(now));
        label();
        onChange?.();
    };
}

// ==========================================
// MODALS: one at a time on top, the page behind can't be clicked or tabbed into
// ==========================================

const modalStack = [];

function openModal(id) {
    const overlay = document.getElementById(id);
    const box = overlay.querySelector(".modal-box");
    const title = box.querySelector("h3");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    if (title) {
        title.id ||= `${id}-title`;
        box.setAttribute("aria-labelledby", title.id);
    }
    if (!overlay.classList.contains("active")) {
        overlay.opener = document.activeElement; // focus goes back here on close
        modalStack.push(overlay);
    }
    overlay.classList.add("active");
    lockPageBehindModal();
    (box.querySelector("input:not([type=hidden]):not([readonly]), select, textarea") || box.querySelector(".btn-primary"))?.focus();
}

function closeModal(overlay) {
    if (typeof overlay === "string") overlay = document.getElementById(overlay);
    if (!overlay?.classList.contains("active")) return;
    overlay.classList.remove("active");
    modalStack.splice(modalStack.indexOf(overlay), 1);
    lockPageBehindModal();
    overlay.opener?.focus();
    const resolve = overlay.resolve; // an ask() dialog waiting for its answer
    overlay.resolve = null;
    resolve?.(overlay.confirmed === true);
}

function lockPageBehindModal() {
    const top = modalStack.at(-1);
    [...document.body.children].forEach(el => el.inert = Boolean(top) && el !== top);
}

let pressedOn = null; // a drag that starts inside a form and ends on the backdrop is not a click outside
document.addEventListener("pointerdown", e => pressedOn = e.target);
document.addEventListener("click", e => {
    const closer = e.target.closest("[data-close]");
    if (closer) closeModal(closer.closest(".modal-overlay"));
    else if (e.target.classList.contains("modal-overlay") && pressedOn === e.target) closeModal(e.target);
});
document.addEventListener("keydown", e => {
    if (e.key === "Escape" && modalStack.length) closeModal(modalStack.at(-1));
    // Clickable cards (role="button" on a div) answer Enter and Space like real buttons
    else if ((e.key === "Enter" || e.key === " ") && e.target.matches?.('[role="button"]:not(button)')) {
        e.preventDefault();
        e.target.click();
    }
});

// Styled stand-in for confirm(): resolves true only when the OK button is chosen
function ask(message, okText = "OK", cancelText = "Cancel") {
    let overlay = document.getElementById("ask-modal");
    if (!overlay) {
        document.body.insertAdjacentHTML("beforeend", `
            <div class="modal-overlay" id="ask-modal">
                <div class="modal-box modal-box-small">
                    <h3 class="ask-message"></h3>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-close></button>
                        <button type="button" class="btn btn-primary"></button>
                    </div>
                </div>
            </div>`);
        overlay = document.getElementById("ask-modal");
        overlay.querySelector(".btn-primary").onclick = () => {
            overlay.confirmed = true;
            closeModal(overlay);
        };
    }
    closeModal(overlay); // a question still open counts as cancelled
    const [cancel, ok] = overlay.querySelectorAll("button");
    overlay.querySelector(".ask-message").textContent = message;
    ok.textContent = okText;
    cancel.textContent = cancelText || "";
    cancel.style.display = cancelText ? "" : "none";
    overlay.confirmed = false;
    return new Promise(resolve => {
        overlay.resolve = resolve;
        openModal("ask-modal");
        (cancelText ? cancel : ok).focus(); // a slip of the Enter key must not confirm a delete
    });
}

// Styled stand-in for alert()
const notify = message => ask(message, "OK", null);

// ==========================================
// API
// ==========================================

// Every API call answers with the full data set. Returns it, or null after telling the user what failed
async function apiCall(method, path, body) {
    try {
        const res = await fetch(`/api/${path}`, {
            method,
            headers: { "Content-Type": "application/json" },
            body: body && JSON.stringify(body)
        });
        if (res.status === 401) { // the login ran out, or the server restarted
            location.href = `/login.html?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`;
            return null;
        }
        const json = await res.json().catch(() => ({})); // a proxy's error page is not JSON
        if (!res.ok) throw new Error(json.error || `The server answered with error ${res.status}.`);
        return json;
    } catch (err) {
        notify(new URLSearchParams(location.search).has("share")
            ? `Could not load this dashboard: ${err.message}\n\nThe link may be wrong or expired, or the dashboard is offline.`
            : `That didn't work: ${err.message}\n\nCheck your internet connection, then reload the page and try again.`);
        return null;
    }
}

// ==========================================
// CHARTS: colors come from the theme's CSS variables, so a redraw after a theme switch recolors them
// ==========================================

function chartColors() {
    const css = getComputedStyle(document.body);
    const v = name => css.getPropertyValue(name).trim();
    return { v, text: v("--text-muted"), grid: v("--chart-grid"), series: i => v(`--series-${(i % 6) + 1}`) };
}

const chartLegend = text => ({ color: text, usePointStyle: true, pointStyle: "rectRounded", padding: 12, font: { family: "Inter", size: 12 } });

// Datasets bring their own backgroundColor. integers: counts, so the axis never shows 2.5
function barChart(canvas, labels, datasets, { yTitle, tooltip = {}, integers = false } = {}) {
    const { text, grid } = chartColors();
    return new Chart(canvas, {
        type: "bar",
        data: { labels, datasets: datasets.map(d => ({ borderRadius: 4, maxBarThickness: 32, categoryPercentage: 0.7, barPercentage: 0.9, ...d })) },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: "index", intersect: false },
            plugins: {
                legend: { display: datasets.length > 1, position: "top", align: "start", labels: chartLegend(text) },
                tooltip: { callbacks: tooltip }
            },
            scales: {
                x: { grid: { display: false }, border: { color: grid }, ticks: { color: text, font: { family: "Inter" } } },
                y: {
                    beginAtZero: true,
                    grid: { color: grid },
                    border: { display: false },
                    title: { display: Boolean(yTitle), text: yTitle, color: text, font: { family: "Inter", size: 12 } },
                    ticks: { color: text, font: { family: "Inter" }, ...(integers && { precision: 0 }) }
                }
            }
        }
    });
}

// Part-to-whole pie. Past 6 slices, the smallest fold into "Other" so colors never repeat
function pieChart(canvas, labels, values, unit = "") {
    if (labels.length > 6) {
        const pairs = labels.map((l, i) => [l, values[i]]).sort((a, b) => b[1] - a[1]);
        labels = [...pairs.slice(0, 5).map(p => p[0]), "Other"];
        values = [...pairs.slice(0, 5).map(p => p[1]), pairs.slice(5).reduce((sum, p) => sum + p[1], 0)];
    }
    const { v, text, series } = chartColors();
    const total = values.reduce((a, b) => a + b, 0);
    const pct = n => (total ? Math.round(n / total * 100) : 0);
    return new Chart(canvas, {
        type: "pie",
        data: { labels, datasets: [{ data: values, backgroundColor: labels.map((_, i) => series(i)), borderColor: v("--bg-secondary"), borderWidth: 2 }] },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: "bottom",
                    labels: {
                        ...chartLegend(text),
                        // Value and share in the legend so slices are not told apart by color alone
                        generateLabels: chart => Chart.overrides.doughnut.plugins.legend.labels.generateLabels(chart)
                            .map(l => ({ ...l, text: `${l.text}: ${values[l.index].toLocaleString()} (${pct(values[l.index])}%)` }))
                    }
                },
                tooltip: { callbacks: { label: ctx => ` ${ctx.raw.toLocaleString()}${unit && ` ${unit}`} (${pct(ctx.raw)}%)` } }
            }
        }
    });
}

// ==========================================
// HELPERS
// ==========================================

function escapeHTML(value) {
    return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

function formatDate(dateStr) {
    if (!dateStr) return "No date";
    const date = new Date(`${dateStr}T00:00`); // local midnight; a bare "YYYY-MM-DD" is read as UTC and shows a day early west of UTC
    return isNaN(date.getTime()) ? dateStr : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// Sidebar tabs on the dashboard pages. The tab is kept in the address (#targets) so a reload stays on it.
// onShow(tab) runs after each switch
function setupTabs(onShow) {
    const items = [...document.querySelectorAll(".sidebar-menu li")];
    const search = document.getElementById("global-search");
    const show = tab => {
        items.forEach(n => n.classList.toggle("active", n.dataset.tab === tab));
        document.querySelectorAll(".tab-panel").forEach(p => p.classList.toggle("active", p.id === `tab-${tab}`));
        // The overview has nothing to search, so say so instead of jumping to another tab mid-typing
        search.disabled = tab === "overview";
        search.placeholder = search.disabled ? "Search is off on Overview" : search.dataset.placeholder;
        history.replaceState(null, "", `#${tab}`);
        document.getElementById("sidebar").classList.remove("active");
        onShow?.(tab);
    };
    search.dataset.placeholder = search.placeholder;
    items.forEach(item => item.addEventListener("click", e => {
        e.preventDefault();
        show(item.dataset.tab);
    }));
    const fromAddress = () => {
        const tab = location.hash.slice(1);
        show(items.some(i => i.dataset.tab === tab) ? tab : "overview");
    };
    window.addEventListener("hashchange", fromAddress); // Back/Forward and #links switch tabs too
    fromAddress();
    return show;
}
