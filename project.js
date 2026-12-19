// Page logic for one user-built project: project.html?id=N

// A share link (?share=<token>) opens the page view-only, with only that project's data
const shareToken = new URLSearchParams(location.search).get("share");
let projectId = Number(new URLSearchParams(location.search).get("id"));
let data = { projects: [], tables: [], rows: [], projectTargets: [] };
let theme = localStorage.getItem("qa_dashboard_theme") || "lightblue";
let charts = {};
let targetFilter = "all";
let rowTarget = null; // { tableId, rowId } while the row modal is open
let columnTableId = null;

const $ = id => document.getElementById(id);
const tables = () => data.tables.filter(t => t.projectId === projectId);
const rowsOf = tableId => data.rows.filter(r => r.tableId === tableId);
const TYPES = { text: "Text", number: "Number", date: "Date" };
const known = type => Object.hasOwn(TYPES, type) ? type : "text";
// Same categories and badge colors as the QA page's targets
const CATEGORY_BADGES = { Manual: "badge-danger", Performance: "badge-success", Automation: "badge-info", Infrastructure: "badge-warning" };

// Every API call answers with the full data set, as on the QA page
async function sync(method, path, body) {
    try {
        const res = await fetch(`/api/${path}`, {
            method,
            headers: { "Content-Type": "application/json" },
            body: body && JSON.stringify(body)
        });
        if (res.status === 401) { // the login ran out, or the server restarted
            location.href = `/login.html?next=${encodeURIComponent(location.pathname + location.search)}`;
            return false;
        }
        const json = await res.json();
        if (!res.ok) throw new Error(json.error);
        Object.assign(data, json);
    } catch (err) {
        alert(shareToken
            ? `Could not load this dashboard: ${err.message}\n\nThe link may be wrong, or the owner's dashboard is offline.`
            : `Database request failed: ${err.message}\n\nCheck that server.py is running and the page is open at http://127.0.0.1:8000`);
        return false;
    }
    renderAll();
    return true;
}

// Disables the submit button while saving so a double click cannot save twice
async function submit(e, method, path, body) {
    e.preventDefault();
    e.submitter.disabled = true;
    const saved = await sync(method, path, body);
    e.submitter.disabled = false;
    if (saved) e.target.closest(".modal-overlay")?.classList.remove("active");
    return saved;
}

document.addEventListener("DOMContentLoaded", async () => {
    $("current-date-span").innerText = new Date().toLocaleDateString("en-US", { weekday: "short", year: "numeric", month: "short", day: "numeric" });
    applyTheme();
    setupNavigation();
    setupModals();
    setupForms();
    await sync("GET", shareToken ? `share/${encodeURIComponent(shareToken)}` : "data");
});

function applyTheme() {
    document.body.className = `${theme}-theme${shareToken ? " read-only" : ""}`;
    renderCharts();
}

function setupNavigation() {
    const items = document.querySelectorAll(".sidebar-menu li");
    items.forEach(item => item.addEventListener("click", e => {
        e.preventDefault();
        items.forEach(n => n.classList.toggle("active", n === item));
        document.querySelectorAll(".tab-panel").forEach(p => p.classList.toggle("active", p.id === `tab-${item.dataset.tab}`));
        // Charts drawn while hidden have no size, so redraw when the overview shows
        if (item.dataset.tab === "overview") renderCharts();
        $("sidebar").classList.remove("active");
    }));
    $("mobile-toggle").onclick = () => $("sidebar").classList.toggle("active");
    // On small screens the open sidebar covers the menu button, so a tap outside closes it
    document.addEventListener("click", e => {
        if (!$("sidebar").contains(e.target) && !$("mobile-toggle").contains(e.target)) $("sidebar").classList.remove("active");
    });
    $("theme-toggle").onclick = () => {
        const themes = ["lightblue", "dark", "light"];
        theme = themes[(themes.indexOf(theme) + 1) % themes.length];
        localStorage.setItem("qa_dashboard_theme", theme);
        applyTheme();
    };
    document.querySelectorAll(".filter-chip").forEach(chip => chip.onclick = () => {
        document.querySelectorAll(".filter-chip").forEach(c => c.classList.toggle("active", c === chip));
        targetFilter = chip.dataset.filter;
        renderTargets();
    });
    $("global-search").addEventListener("input", () => {
        // The overview has nothing to filter, so show the tables the search acts on
        if ($("tab-overview")?.classList.contains("active")) document.querySelector('[data-tab="tables"]').click();
        applySearch();
    });
}

function setupModals() {
    document.querySelectorAll("[data-close]").forEach(b => b.onclick = () => $(b.dataset.close).classList.remove("active"));
    document.querySelectorAll(".modal-overlay").forEach(o => o.addEventListener("click", e => e.target === o && o.classList.remove("active")));
    document.addEventListener("keydown", e => e.key === "Escape" && document.querySelectorAll(".modal-overlay").forEach(o => o.classList.remove("active")));
}

function openModal(id) {
    $(id).classList.add("active");
    $(id).querySelector("input")?.focus();
}

// ==========================================
// FORMS
// ==========================================

function attrRow(name = "", type = "text") {
    const row = document.createElement("div");
    row.className = "attr-row";
    row.innerHTML = `
        <input type="text" placeholder="Attribute name, e.g. Month" maxlength="60" aria-label="Attribute name" value="${escapeHTML(name)}">
        <select aria-label="Attribute type">${Object.entries(TYPES).map(([v, l]) => `<option value="${v}" ${v === type ? "selected" : ""}>${l}</option>`).join("")}</select>
        <button type="button" class="btn-icon btn-delete" title="Remove attribute" aria-label="Remove attribute"><i data-lucide="x"></i></button>`;
    row.querySelector("button").onclick = () => $("attr-list").children.length > 1 && row.remove();
    $("attr-list").appendChild(row);
    lucide.createIcons();
}

// Returns an error message, or "" when the names are fine
function checkNames(names) {
    if (names.some(n => !n)) return "Every attribute needs a name.";
    const lower = names.map(n => n.toLowerCase());
    if (new Set(lower).size !== lower.length) return "Attribute names must be different.";
    return "";
}

function setupForms() {
    $("create-table-btn").onclick = () => {
        $("table-form").reset();
        $("attr-list").innerHTML = "";
        attrRow("Name", "text");
        attrRow("Value", "number");
        openModal("table-modal");
    };
    $("add-attr-btn").onclick = () => attrRow();

    $("table-form").onsubmit = e => {
        const columns = [...$("attr-list").children].map(r => ({ name: r.querySelector("input").value.trim(), type: r.querySelector("select").value }));
        const error = checkNames(columns.map(c => c.name));
        if (error) { e.preventDefault(); return alert(error); }
        submit(e, "POST", "tables", { projectId, name: $("table-name").value.trim(), columns });
    };

    $("column-form").onsubmit = e => {
        const table = data.tables.find(t => t.id === columnTableId);
        const columns = [...table.columns, { name: $("column-name").value.trim(), type: $("column-type").value }];
        const error = checkNames(columns.map(c => c.name));
        if (error) { e.preventDefault(); return alert(error); }
        submit(e, "PUT", `tables/${table.id}`, { columns });
    };

    $("row-form").onsubmit = e => {
        const table = data.tables.find(t => t.id === rowTarget.tableId);
        const old = data.rows.find(r => r.id === rowTarget.rowId);
        const values = { ...old?.data };
        table.columns.forEach((c, i) => {
            const raw = $(`row-field-${i}`).value.trim();
            values[c.name] = raw === "" ? null : c.type === "number" ? Number(raw) : raw;
        });
        if (old) submit(e, "PUT", `rows/${old.id}`, { data: values });
        else submit(e, "POST", "rows", { tableId: table.id, data: values });
    };

    $("new-target-form").onsubmit = async e => {
        if (await submit(e, "POST", "projectTargets", { projectId, title: $("target-title").value.trim(), category: $("target-category").value, date: $("target-date").value, completed: false })) {
            e.target.reset();
        }
    };

    // Buttons inside rendered tables and targets
    document.body.addEventListener("click", e => {
        const btn = e.target.closest("[data-action]");
        if (!btn) return;
        const id = Number(btn.dataset.id);
        const actions = {
            addRow: () => openRowModal(id),
            editRow: () => openRowModal(data.rows.find(r => r.id === id).tableId, id),
            deleteRow: () => confirm("Delete this row?") && sync("DELETE", `rows/${id}`),
            addColumn: () => { columnTableId = id; $("column-form").reset(); openModal("column-modal"); },
            deleteTable: () => confirm(`Delete table "${data.tables.find(t => t.id === id).name}" and all its rows?`) && sync("DELETE", `tables/${id}`),
            deleteTarget: () => confirm("Delete this target?") && sync("DELETE", `projectTargets/${id}`),
        };
        actions[btn.dataset.action]?.();
    });
    document.body.addEventListener("change", async e => {
        if (e.target.dataset.action !== "toggleTarget") return;
        const id = Number(e.target.dataset.id);
        const target = data.projectTargets.find(t => t.id === id);
        // On failure, redraw so the checkbox goes back to what the database holds
        if (!await sync("PUT", `projectTargets/${id}`, { completed: !target.completed })) renderTargets();
    });
}

function openRowModal(tableId, rowId = null) {
    rowTarget = { tableId, rowId };
    const table = data.tables.find(t => t.id === tableId);
    const row = data.rows.find(r => r.id === rowId);
    $("row-modal-title").innerText = `${row ? "Edit" : "Add"} Row: ${table.name}`;
    // Only a known type reaches the HTML, whatever is stored
    $("row-fields").innerHTML = table.columns.map((c, i) => `
        <div class="form-group">
            <label for="row-field-${i}">${escapeHTML(c.name)} (${TYPES[known(c.type)]})</label>
            <input id="row-field-${i}" type="${known(c.type)}" ${c.type === "number" ? 'step="any"' : ""} value="${escapeHTML(row?.data[c.name] ?? "")}">
        </div>`).join("");
    openModal("row-modal");
}

// ==========================================
// RENDER
// ==========================================

function renderAll() {
    if (shareToken) projectId = data.projects[0]?.id; // a share reply holds just one project
    const project = data.projects.find(p => p.id === projectId);
    if (!project) {
        document.querySelector(".content-wrapper").innerHTML = `<p class="empty-note">Project not found. <a href="/">Back to all projects</a></p>`;
        return;
    }
    $("project-name").innerText = project.name;
    document.title = `${project.name} | My Personal Dashboard`;
    renderTables();
    renderOverview();
    renderTargets();
    lucide.createIcons();
}

function cell(value, type) {
    if (value === null || value === undefined) return `<span class="text-muted">&ndash;</span>`;
    return escapeHTML(type === "number" ? Number(value).toLocaleString() : value);
}

function renderTables() {
    const list = tables();
    $("tables-list").innerHTML = list.length ? "" : `<p class="empty-note">No tables yet.${shareToken ? "" : ' Click "Create Table" to add your first one.'}</p>`;
    list.forEach(table => {
        const rows = rowsOf(table.id);
        $("tables-list").insertAdjacentHTML("beforeend", `
            <div class="user-table-card">
                <div class="flex-header">
                    <h3>${escapeHTML(table.name)} <span class="badge badge-info">${rows.length} row${rows.length === 1 ? "" : "s"}</span></h3>
                    <div class="table-card-actions">
                        <button class="btn btn-primary" data-action="addRow" data-id="${table.id}"><i data-lucide="plus"></i> Row</button>
                        <button class="btn btn-secondary" data-action="addColumn" data-id="${table.id}"><i data-lucide="columns-3"></i> Column</button>
                        <button class="btn-icon btn-delete" data-action="deleteTable" data-id="${table.id}" title="Delete table" aria-label="Delete table ${escapeHTML(table.name)}"><i data-lucide="trash-2"></i></button>
                    </div>
                </div>
                <div class="table-wrapper">
                    <table>
                        <thead><tr>${table.columns.map(c => `<th>${escapeHTML(c.name)}</th>`).join("")}<th class="actions-col">Actions</th></tr></thead>
                        <tbody>${rows.length ? rows.map(r => `
                            <tr data-row>${table.columns.map(c => `<td>${cell(r.data[c.name], c.type)}</td>`).join("")}
                                <td class="actions-col"><div class="action-btns">
                                    <button class="btn-icon btn-edit" data-action="editRow" data-id="${r.id}" title="Edit row" aria-label="Edit row"><i data-lucide="edit-3"></i></button>
                                    <button class="btn-icon btn-delete" data-action="deleteRow" data-id="${r.id}" title="Delete row" aria-label="Delete row"><i data-lucide="trash-2"></i></button>
                                </div></td>
                            </tr>`).join("") : `<tr><td colspan="${table.columns.length + 1}" class="empty-note">No rows yet.${shareToken ? "" : ' Click "+ Row".'}</td></tr>`}
                        </tbody>
                    </table>
                </div>
            </div>`);
    });
}

function renderOverview() {
    const list = tables();
    $("table-tiles").innerHTML = list.length ? "" : `<p class="empty-note">No tables yet.${shareToken ? "" : ' Go to Activities and click "Create Table".'}</p>`;
    $("table-charts").innerHTML = "";
    list.forEach(table => {
        const rows = rowsOf(table.id);
        const num = table.columns.find(c => c.type === "number");
        const total = num ? rows.reduce((s, r) => s + (Number(r.data[num.name]) || 0), 0) : null;
        $("table-tiles").insertAdjacentHTML("beforeend", `
            <div class="metric-card clickable project-card" data-goto-tables>
                <div class="card-header">
                    <div class="icon-wrapper"><i data-lucide="table"></i></div>
                    <span class="card-tag">${escapeHTML(table.name)}</span>
                </div>
                <div class="stats-row">
                    <div class="stat-item"><span class="stat-label">Rows</span><span class="stat-val">${rows.length}</span></div>
                    <div class="stat-item"><span class="stat-label">Columns</span><span class="stat-val">${table.columns.length}</span></div>
                    ${num ? `<div class="stat-item"><span class="stat-label">Total ${escapeHTML(num.name)}</span><span class="stat-val text-primary">${total.toLocaleString()}</span></div>` : ""}
                </div>
            </div>`);
        const boxes = chartPlan(table, rows).map(c => `
            <div class="chart-container-box">
                <div class="chart-header"><h3>${escapeHTML(c.title)}</h3></div>
                <div class="canvas-wrapper"><canvas id="${c.id}" role="img" aria-label="${escapeHTML(c.title)}"></canvas></div>
            </div>`).join("");
        $("table-charts").insertAdjacentHTML("beforeend", `
            <h2 class="section-title"><i data-lucide="table"></i> ${escapeHTML(table.name)}</h2>
            ${boxes ? `<div class="charts-section">${boxes}</div>` : `<p class="empty-note">Add rows to see charts.</p>`}`);
    });
    document.querySelectorAll("[data-goto-tables]").forEach(t => t.onclick = () => document.querySelector('[data-tab="tables"]').click());
    renderCharts();
}

// Picks charts from the column types: a text/date column gives the labels, number columns give the values
function chartPlan(table, rows) {
    if (!rows.length) return [];
    const label = table.columns.find(c => c.type !== "number");
    const nums = table.columns.filter(c => c.type === "number");
    const labels = rows.map((r, i) => label ? String(r.data[label.name] ?? "(blank)") : `Row ${i + 1}`);
    const plan = [];
    if (nums.length) {
        plan.push({
            id: `chart-${table.id}-bar`, type: "bar", labels,
            title: `${nums.map(c => c.name).join(", ")}${label ? ` by ${label.name}` : ""}`,
            series: nums.map(c => ({ label: c.name, data: rows.map(r => r.data[c.name] ?? null) }))
        });
        const values = rows.map(r => Number(r.data[nums[0].name]) || 0);
        // A pie only makes sense for parts of a whole: labelled, no negatives
        if (label && values.every(v => v >= 0) && values.some(v => v > 0)) {
            plan.push({ id: `chart-${table.id}-pie`, type: "pie", labels, data: values, title: `Share of ${nums[0].name}` });
        }
    } else if (label) {
        const counts = {};
        labels.forEach(l => counts[l] = (counts[l] || 0) + 1);
        const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
        plan.push({ id: `chart-${table.id}-pie`, type: "pie", labels: sorted.map(e => e[0]), data: sorted.map(e => e[1]), title: `Rows by ${label.name}` });
    }
    return plan;
}

function renderCharts() {
    Object.values(charts).forEach(c => c.destroy());
    charts = {};
    if (!$("tab-overview").classList.contains("active")) return;
    const css = getComputedStyle(document.body);
    const v = name => css.getPropertyValue(name).trim();
    const text = v("--text-muted");
    const grid = v("--chart-grid");
    const color = i => v(`--series-${(i % 6) + 1}`);
    const legend = { color: text, usePointStyle: true, pointStyle: "rectRounded", padding: 12, font: { family: "Inter", size: 12 } };

    tables().forEach(table => chartPlan(table, rowsOf(table.id)).forEach(c => {
        const canvas = $(c.id);
        if (!canvas) return;
        if (c.type === "bar") {
            charts[c.id] = new Chart(canvas, {
                type: "bar",
                data: { labels: c.labels, datasets: c.series.map((s, i) => ({ ...s, backgroundColor: color(i), borderRadius: 4, maxBarThickness: 32 })) },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    interaction: { mode: "index", intersect: false },
                    plugins: { legend: { display: c.series.length > 1, position: "top", align: "start", labels: legend } },
                    scales: {
                        x: { grid: { display: false }, border: { color: grid }, ticks: { color: text } },
                        y: { beginAtZero: true, grid: { color: grid }, border: { display: false }, ticks: { color: text } }
                    }
                }
            });
            return;
        }
        // Past 6 slices the tail folds into "Other" so colors never repeat
        let { labels, data: values } = c;
        if (labels.length > 6) {
            values = [...values.slice(0, 5), values.slice(5).reduce((a, b) => a + b, 0)];
            labels = [...labels.slice(0, 5), "Other"];
        }
        const total = values.reduce((a, b) => a + b, 0);
        const pct = n => (total ? Math.round(n / total * 100) : 0);
        charts[c.id] = new Chart(canvas, {
            type: "pie",
            data: { labels, datasets: [{ data: values, backgroundColor: labels.map((_, i) => color(i)), borderColor: v("--bg-secondary"), borderWidth: 2 }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: "bottom",
                        labels: {
                            ...legend,
                            // Value and share in the legend so slices are not told apart by color alone
                            generateLabels: chart => Chart.overrides.doughnut.plugins.legend.labels.generateLabels(chart)
                                .map(l => ({ ...l, text: `${l.text}: ${values[l.index].toLocaleString()} (${pct(values[l.index])}%)` }))
                        }
                    },
                    tooltip: { callbacks: { label: ctx => ` ${ctx.raw.toLocaleString()} (${pct(ctx.raw)}%)` } }
                }
            }
        });
    }));
}

function renderTargets() {
    let list = data.projectTargets.filter(t => t.projectId === projectId);
    if (targetFilter !== "all") list = list.filter(t => t.completed === (targetFilter === "completed"));
    list.sort((a, b) => a.completed === b.completed ? new Date(a.date) - new Date(b.date) : a.completed ? 1 : -1);
    $("targets-list-element").innerHTML = list.length ? list.map(t => `
        <div class="target-todo-card ${t.completed ? "completed" : ""}">
            <div class="target-card-top">
                <label class="checkbox-container">
                    <input type="checkbox" ${t.completed ? "checked" : ""} ${shareToken ? "disabled" : ""} data-action="toggleTarget" data-id="${t.id}" aria-label="Done">
                    <span class="checkmark"></span>
                </label>
                <span class="target-title-text">${escapeHTML(t.title)}</span>
            </div>
            <div class="target-card-meta">
                ${t.category ? `<span class="badge ${CATEGORY_BADGES[t.category] || "badge-info"}">${escapeHTML(t.category)}</span>` : ""}
                <span class="target-date-badge"><i data-lucide="clock"></i><span>${formatDate(t.date)}</span></span>
                <button class="target-delete-btn" data-action="deleteTarget" data-id="${t.id}" title="Delete target" aria-label="Delete target"><i data-lucide="trash-2"></i></button>
            </div>
        </div>`).join("") : `<div class="empty-note" style="grid-column: 1 / -1;">No targets matching filter.</div>`;
    lucide.createIcons();
    applySearch(); // every redraw ends here: renderAll calls this last, and so do the filter chips
}

// Hides table rows and targets that don't contain the search text
function applySearch() {
    const query = $("global-search").value.trim().toLowerCase();
    const filter = els => els.forEach(el => el.style.display = el.textContent.toLowerCase().includes(query) ? "" : "none");
    document.querySelectorAll("#tables-list tbody").forEach(tbody => {
        tbody.querySelector(".no-matches")?.remove();
        const rows = [...tbody.querySelectorAll("tr[data-row]")];
        filter(rows);
        if (rows.length && rows.every(r => r.style.display === "none")) {
            const span = tbody.closest("table").tHead.rows[0].cells.length;
            tbody.insertAdjacentHTML("beforeend", `<tr class="no-matches"><td colspan="${span}" class="empty-note">No matches for "${escapeHTML(query)}".</td></tr>`);
        }
    });
    filter([...document.querySelectorAll("#targets-list-element .target-todo-card")]);
}

function escapeHTML(value) {
    return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

function formatDate(dateStr) {
    const date = new Date(`${dateStr}T00:00`); // local midnight; a bare "YYYY-MM-DD" is read as UTC and shows a day early west of UTC
    return isNaN(date.getTime()) ? dateStr : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
