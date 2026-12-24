// Shared by every page. Loaded first inside <body>, so the saved theme is applied before anything paints.
// Also: theme switching, modal windows, confirm/alert dialogs, API calls, charts, and what the two dashboard pages share.

// A share link (?share=<token>) opens a dashboard page view-only, with only that project's data
const shareToken = new URLSearchParams(location.search).get("share");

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
    refocus(overlay.opener);
    const resolve = overlay.resolve; // an ask() dialog waiting for its answer
    overlay.resolve = null;
    resolve?.(overlay.confirmed === true);
}

function lockPageBehindModal() {
    const top = modalStack.at(-1);
    [...document.body.children].forEach(el => el.inert = Boolean(top) && el !== top && el.id !== "toast");
}

// Focuses an element. If a redraw replaced it, focuses its replacement (same data- attributes), or else the page
function refocus(el) {
    if (el?.isConnected) return el.focus();
    if (!el) return;
    const data = [...el.attributes].filter(a => a.name.startsWith("data-")).map(a => `[${a.name}="${CSS.escape(a.value)}"]`).join("");
    const again = data && document.querySelector(el.tagName + data);
    if (again) return again.focus();
    const main = document.querySelector("main");
    main.tabIndex = -1;
    main.focus({ preventScroll: true });
}

// Runs a redraw without throwing keyboard users back to the top of the page
function keepFocus(redraw) {
    const el = document.activeElement;
    redraw();
    if (el && !el.isConnected) refocus(el);
}

let pressedOn = null; // a drag that starts inside a form and ends on the backdrop is not a click outside
document.addEventListener("pointerdown", e => pressedOn = e.target);
document.addEventListener("click", e => {
    const closer = e.target.closest("[data-close]");
    if (e.target.closest("#logout")) logout();
    else if (closer) closeModal(closer.closest(".modal-overlay"));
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

// Trimmed when the user leaves the field or submits, so "required" also refuses a field with only spaces
document.addEventListener("change", e => {
    if (e.target.matches("input[type=text], textarea")) e.target.value = e.target.value.trim();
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

// A short message in the corner that goes away by itself
document.body.insertAdjacentHTML("beforeend", `<div id="toast" role="status"></div>`);
let toastTimer;
function toast(message) {
    const el = document.getElementById("toast");
    el.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.textContent = "", 2500);
}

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
        if (method !== "GET") toast(method === "DELETE" ? "Deleted" : "Saved");
        return json;
    } catch (err) {
        notify(shareToken
            ? `Could not load this dashboard: ${err.message}\n\nThe link may be wrong or expired, or the dashboard is offline.`
            : `That didn't work: ${err.message}\n\nCheck your internet connection, then reload the page and try again.`);
        return null;
    } finally {
        document.querySelector(".loading-note")?.remove();
    }
}

async function logout() {
    await fetch("/api/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    location.href = "/login.html";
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

// Table cells stay on one line; long text wraps instead of stretching the table
const wrapClass = value => String(value).length > 40 ? "wrap-cell" : "";

// YYYY-MM-DD in local time, like a date input's value
const today = () => new Date().toLocaleDateString("en-CA");

// ==========================================
// DASHBOARD PAGES (qa.html and project.html)
// ==========================================

function updateHeaderDate() {
    document.getElementById("current-date-span").innerText =
        new Date().toLocaleDateString("en-US", { weekday: "short", year: "numeric", month: "short", day: "numeric" });
}

function toggleSidebar(open) {
    document.getElementById("sidebar").classList.toggle("active", open);
    document.getElementById("mobile-toggle").setAttribute("aria-expanded", open);
}

// On small screens the sidebar is a menu: the button opens it, a tap outside or Escape closes it
function setupSidebarToggle() {
    const sidebar = document.getElementById("sidebar");
    const button = document.getElementById("mobile-toggle");
    const isOpen = () => sidebar.classList.contains("active");
    button.onclick = () => toggleSidebar(!isOpen());
    document.addEventListener("click", e => {
        if (isOpen() && !sidebar.contains(e.target) && !button.contains(e.target)) toggleSidebar(false);
    });
    document.addEventListener("keydown", e => {
        if (e.key !== "Escape" || !isOpen()) return;
        toggleSidebar(false);
        button.focus();
    });
}

// Hides table rows and targets that don't contain the search text. Runs again after every redraw
function applySearch() {
    const query = document.getElementById("global-search").value.trim().toLowerCase();
    const filter = (box, items, wrap) => {
        box.querySelector(".no-matches")?.remove();
        items.forEach(el => el.hidden = !el.textContent.toLowerCase().includes(query));
        if (items.length && items.every(el => el.hidden)) {
            box.insertAdjacentHTML("beforeend", wrap(`No matches for "${escapeHTML(query)}".`));
        }
    };
    document.querySelectorAll("main tbody").forEach(tbody => filter(tbody, [...tbody.querySelectorAll("tr[data-row]")],
        text => `<tr class="no-matches"><td colspan="${tbody.parentElement.tHead.rows[0].cells.length}" class="empty-note">${text}</td></tr>`));
    const list = document.getElementById("targets-list-element");
    filter(list, [...list.querySelectorAll(".target-todo-card")], text => `<div class="empty-note no-matches">${text}</div>`);
}

// Phones show each table row as a card, where every cell needs its column's name (see PHONES in styles.css)
function labelCells() {
    document.querySelectorAll("main tr[data-row]").forEach(row => {
        const heads = row.closest("table").tHead.rows[0].cells;
        [...row.cells].forEach((cell, i) => cell.dataset.label = heads[i].textContent);
    });
}

let targetFilter = "all";

function setupTargetFilter(onChange) {
    const chips = [...document.querySelectorAll(".filter-chip")];
    chips.forEach(chip => chip.onclick = () => {
        chips.forEach(c => {
            c.classList.toggle("active", c === chip);
            c.setAttribute("aria-pressed", c === chip);
        });
        targetFilter = chip.dataset.filter;
        onChange();
    });
}

// The QA page's categories have their own badge colors; any other category is blue
const CATEGORY_BADGES = { Manual: "badge-neutral", Performance: "badge-success", Automation: "badge-info", Infrastructure: "badge-warning" };

// Pending targets first, then by due date
function renderTargetCards(targets) {
    const list = targets
        .filter(t => targetFilter === "all" || t.completed === (targetFilter === "completed"))
        .sort((a, b) => a.completed === b.completed ? new Date(a.date) - new Date(b.date) : a.completed ? 1 : -1);
    document.getElementById("targets-list-element").innerHTML = list.map(t => {
        const overdue = !t.completed && t.date < today();
        return `
        <div class="target-todo-card ${t.completed ? "completed" : ""}">
            <div class="target-card-top">
                <label class="checkbox-container">
                    <input type="checkbox" ${t.completed ? "checked" : ""} ${shareToken ? "disabled" : ""} data-action="toggleTarget" data-id="${t.id}" aria-label="Done: ${escapeHTML(t.title)}">
                    <span class="checkmark"></span>
                </label>
                <span class="target-title-text">${escapeHTML(t.title)}</span>
            </div>
            <div class="target-card-meta">
                ${t.category ? `<span class="badge ${CATEGORY_BADGES[t.category] || "badge-info"}">${escapeHTML(t.category)}</span>` : ""}
                <span class="target-date-badge ${overdue ? "text-danger" : ""}"><i data-lucide="clock"></i><span>${overdue ? "Overdue: " : ""}${formatDate(t.date)}</span></span>
                <button type="button" class="btn-icon btn-delete target-delete-btn" data-action="deleteTarget" data-id="${t.id}" title="Delete target" aria-label="Delete target ${escapeHTML(t.title)}"><i data-lucide="trash-2"></i></button>
            </div>
        </div>`;
    }).join("") || `<div class="empty-note">No targets matching filter.</div>`;
    lucide.createIcons();
    applySearch();
}

// Sidebar tabs on the dashboard pages. The tab is kept in the address (#targets) so a reload stays on it.
// onShow(tab) runs after each switch
function setupTabs(onShow) {
    const items = [...document.querySelectorAll(".sidebar-menu li")];
    const search = document.getElementById("global-search");
    const show = tab => {
        items.forEach(n => {
            n.classList.toggle("active", n.dataset.tab === tab);
            n.querySelector("a").setAttribute("aria-current", n.dataset.tab === tab ? "page" : "false");
        });
        document.querySelectorAll(".tab-panel").forEach(p => p.classList.toggle("active", p.id === `tab-${tab}`));
        search.closest(".search-bar").hidden = tab === "overview"; // nothing to search there
        history.replaceState(null, "", `#${tab}`);
        toggleSidebar(false);
        onShow?.(tab);
    };
    search.addEventListener("input", applySearch);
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
