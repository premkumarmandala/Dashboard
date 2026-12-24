// Page logic for one user-built project: project.html?id=N

let projectId = Number(new URLSearchParams(location.search).get("id"));
let data = { projects: [], tables: [], rows: [], projectTargets: [] };
let charts = {};
let rowTarget = null; // { tableId, rowId } while the row modal is open
let columnTableId = null;
let editTableId = null; // null while the table window creates a new table

const $ = id => document.getElementById(id);
const tables = () => data.tables.filter(t => t.projectId === projectId);
const rowsOf = tableId => data.rows.filter(r => r.tableId === tableId);
const TYPES = { text: "Text", number: "Number", date: "Date" };
const known = type => Object.hasOwn(TYPES, type) ? type : "text";

// Every API call answers with the full data set, as on the QA page
async function sync(method, path, body) {
    const json = await apiCall(method, path, body);
    if (!json) return false;
    Object.assign(data, json);
    keepFocus(renderAll);
    return true;
}

// Disables the submit button while saving so a double click cannot save twice
async function submit(e, method, path, body) {
    e.preventDefault();
    e.submitter.disabled = true;
    const saved = await sync(method, path, body);
    e.submitter.disabled = false;
    if (saved) closeModal(e.target.closest(".modal-overlay"));
    return saved;
}

document.addEventListener("DOMContentLoaded", async () => {
    updateHeaderDate();
    setInterval(updateHeaderDate, 60000);
    if (shareToken) document.body.classList.add("read-only");
    setupThemeToggle(renderCharts);
    setupNavigation();
    setupForms();
    // Chart.js sizes the axes with the font it has; redraw once Inter is in, or the first digits get cut off
    document.fonts.ready.then(renderCharts);
    await sync("GET", shareToken ? `share/${encodeURIComponent(shareToken)}` : "data");
});

function setupNavigation() {
    // Charts drawn while hidden have no size, so redraw when the overview shows
    setupTabs(tab => tab === "overview" && renderCharts());
    setupSidebarToggle();
    setupTargetFilter(renderTargets);
}

// ==========================================
// FORMS
// ==========================================

// saved: a column the table already has. Its type is fixed and it can't be removed, as rows hold its values
function attrRow(name = "", type = "text", saved = false) {
    const row = document.createElement("div");
    row.className = "attr-row";
    if (saved) row.dataset.old = name;
    row.innerHTML = `
        <input type="text" placeholder="Attribute name, e.g. Month" maxlength="60" aria-label="Attribute name" value="${escapeHTML(name)}">
        <select aria-label="Attribute type" ${saved ? "disabled" : ""}>${Object.entries(TYPES).map(([v, l]) => `<option value="${v}" ${v === type ? "selected" : ""}>${l}</option>`).join("")}</select>
        ${saved ? "" : `<button type="button" class="btn-icon btn-delete" title="Remove attribute" aria-label="Remove attribute"><i data-lucide="x"></i></button>`}`;
    if (!saved) row.querySelector("button").onclick = () => row.remove();
    $("attr-list").appendChild(row);
    lucide.createIcons();
    return row;
}

// table: the one to edit, or nothing to create one
function openTableModal(table) {
    editTableId = table?.id ?? null;
    $("table-form").reset();
    formError($("table-form"), "");
    $("attr-list").innerHTML = "";
    $("table-modal-title").innerText = table ? "Edit Table" : "Create Table";
    $("table-submit").innerText = table ? "Save Table" : "Create Table";
    $("table-name").value = table?.name ?? "";
    if (table) table.columns.forEach(c => attrRow(c.name, c.type, true));
    else {
        attrRow("Name", "text");
        attrRow("Value", "number");
    }
    openModal("table-modal");
}

function formError(form, message) {
    form.querySelector(".form-error").innerText = message;
}

// Returns an error message, or "" when the names are fine
function checkNames(names) {
    if (names.some(n => !n)) return "Every attribute needs a name.";
    const lower = names.map(n => n.toLowerCase());
    if (new Set(lower).size !== lower.length) return "Attribute names must be different.";
    return "";
}

function setupForms() {
    $("create-table-btn").onclick = () => openTableModal();
    $("add-attr-btn").onclick = () => attrRow().querySelector("input").focus();

    $("table-form").onsubmit = e => {
        const attrs = [...$("attr-list").children].map(r => ({ old: r.dataset.old, name: r.querySelector("input").value.trim(), type: r.querySelector("select").value }));
        const columns = attrs.map(({ name, type }) => ({ name, type }));
        const error = checkNames(columns.map(c => c.name));
        formError(e.target, error);
        if (error) return e.preventDefault();
        const name = $("table-name").value.trim();
        if (editTableId === null) return submit(e, "POST", "tables", { projectId, name, columns });
        const renamed = Object.fromEntries(attrs.filter(a => a.old !== undefined && a.old !== a.name).map(a => [a.old, a.name]));
        submit(e, "PUT", `tables/${editTableId}`, { name, columns, renamed });
    };

    $("column-form").onsubmit = e => {
        const table = data.tables.find(t => t.id === columnTableId);
        const columns = [...table.columns, { name: $("column-name").value.trim(), type: $("column-type").value }];
        const error = checkNames(columns.map(c => c.name));
        formError(e.target, error);
        if (error) return e.preventDefault();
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
        const blank = Object.values(values).every(v => v === null);
        formError(e.target, blank ? "Fill in at least one value." : "");
        if (blank) return e.preventDefault();
        if (old) submit(e, "PUT", `rows/${old.id}`, { data: values });
        else submit(e, "POST", "rows", { tableId: table.id, data: values });
    };

    $("new-target-form").onsubmit = async e => {
        if (await submit(e, "POST", "projectTargets", { projectId, title: $("target-title").value.trim(), category: $("target-category").value.trim() || null, date: $("target-date").value, completed: false })) {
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
            deleteRow: async () => await ask("Delete this row?", "Delete") && sync("DELETE", `rows/${id}`),
            addColumn: () => { columnTableId = id; $("column-form").reset(); formError($("column-form"), ""); openModal("column-modal"); },
            editTable: () => openTableModal(data.tables.find(t => t.id === id)),
            deleteTable: async () => await ask(`Delete table "${data.tables.find(t => t.id === id).name}" and all its rows?`, "Delete") && sync("DELETE", `tables/${id}`),
            deleteTarget: async () => await ask("Delete this target?", "Delete") && sync("DELETE", `projectTargets/${id}`),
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
    formError($("row-form"), "");
    openModal("row-modal");
}

// ==========================================
// RENDER
// ==========================================

function renderAll() {
    if (shareToken) projectId = data.projects[0]?.id; // a share reply holds just one project
    const project = data.projects.find(p => p.id === projectId);
    if (!project) {
        document.querySelector(".content-wrapper").innerHTML = `<p class="empty-note">Project not found.${shareToken ? "" : ' <a href="/">Back to all projects</a>'}</p>`;
        return;
    }
    $("project-name").innerText = project.name;
    document.title = `${project.name} | My Personal Dashboard`;
    renderTables();
    labelCells();
    renderOverview();
    renderTargets();
    lucide.createIcons();
}

function cell(value, type) {
    if (value === null || value === undefined) return `<td class="text-muted ${type === "number" ? "num" : ""}">&ndash;</td>`;
    if (type === "number") return `<td class="num">${escapeHTML(Number(value).toLocaleString())}</td>`;
    return `<td class="${wrapClass(value)}">${escapeHTML(type === "date" ? formatDate(value) : value)}</td>`;
}

function renderTables() {
    const list = tables();
    $("tables-list").innerHTML = list.length ? "" : `<p class="empty-note">No tables yet.${shareToken ? "" : ' Click "Create Table" to add your first one.'}</p>`;
    list.forEach(table => {
        const rows = rowsOf(table.id);
        $("tables-list").insertAdjacentHTML("beforeend", `
            <div class="user-table-card" id="table-${table.id}">
                <div class="flex-header">
                    <h3>${escapeHTML(table.name)} <span class="badge badge-info">${rows.length} row${rows.length === 1 ? "" : "s"}</span></h3>
                    <div class="table-card-actions">
                        <button class="btn btn-primary" data-action="addRow" data-id="${table.id}"><i data-lucide="plus"></i> Row</button>
                        <button class="btn btn-secondary" data-action="addColumn" data-id="${table.id}"><i data-lucide="columns-3"></i> Column</button>
                        <button class="btn-icon" data-action="editTable" data-id="${table.id}" title="Rename table or columns" aria-label="Rename table ${escapeHTML(table.name)} or its columns"><i data-lucide="edit-3"></i></button>
                        <button class="btn-icon btn-delete" data-action="deleteTable" data-id="${table.id}" title="Delete table" aria-label="Delete table ${escapeHTML(table.name)}"><i data-lucide="trash-2"></i></button>
                    </div>
                </div>
                <div class="table-wrapper">
                    <table>
                        <thead><tr>${table.columns.map(c => `<th class="${c.type === "number" ? "num" : ""}">${escapeHTML(c.name)}</th>`).join("")}<th class="actions-col">Actions</th></tr></thead>
                        <tbody>${rows.length ? rows.map((r, i) => `
                            <tr data-row>${table.columns.map(c => cell(r.data[c.name], c.type)).join("")}
                                <td class="actions-col"><div class="action-btns">
                                    <button class="btn-icon btn-edit" data-action="editRow" data-id="${r.id}" title="Edit row" aria-label="Edit row ${i + 1} of ${escapeHTML(table.name)}"><i data-lucide="edit-3"></i></button>
                                    <button class="btn-icon btn-delete" data-action="deleteRow" data-id="${r.id}" title="Delete row" aria-label="Delete row ${i + 1} of ${escapeHTML(table.name)}"><i data-lucide="trash-2"></i></button>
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
            <div class="metric-card clickable project-card" data-goto-table="${table.id}" tabindex="0" role="button" aria-label="Open table ${escapeHTML(table.name)} in Activities">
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
    document.querySelectorAll("[data-goto-table]").forEach(t => t.onclick = () => {
        document.querySelector('[data-tab="tables"]').click();
        $(`table-${t.dataset.gotoTable}`).scrollIntoView();
    });
    renderCharts();
}

// Picks charts from the column types: a text/date column gives the labels, number columns give the values
function chartPlan(table, rows) {
    if (!rows.length) return [];
    const label = table.columns.find(c => c.type !== "number");
    const allNums = table.columns.filter(c => c.type === "number");
    const nums = allNums.slice(0, 6); // the 6 chart colors never repeat
    const labels = rows.map((r, i) => label ? String(r.data[label.name] ?? "(blank)") : `Row ${i + 1}`);
    const plan = [];
    if (nums.length) {
        plan.push({
            id: `chart-${table.id}-bar`, type: "bar", labels,
            title: `${nums.map(c => c.name).join(", ")}${label ? ` by ${label.name}` : ""}${allNums.length > 6 ? ` (first 6 of ${allNums.length} number columns)` : ""}`,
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
    if (!$("tab-overview")?.classList.contains("active")) return; // gone when the project was not found
    const { series } = chartColors();
    tables().forEach(table => chartPlan(table, rowsOf(table.id)).forEach(c => {
        const canvas = $(c.id);
        if (!canvas) return;
        charts[c.id] = c.type === "bar"
            ? barChart(canvas, c.labels, c.series.map((s, i) => ({ ...s, backgroundColor: series(i) })))
            : pieChart(canvas, c.labels, c.data);
    }));
}

function renderTargets() {
    renderTargetCards(data.projectTargets.filter(t => t.projectId === projectId));
}
