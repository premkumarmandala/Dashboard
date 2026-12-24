// ==========================================
// APP STATE MANAGEMENT
// ==========================================

let state = {
    manual: [],
    performance: [],
    targets: []
};

// Every API call answers with the full, current data set from the database
async function sync(method, path, body) {
    const data = await apiCall(method, path, body);
    if (!data) return false;
    Object.assign(state, data);
    keepFocus(renderAll);
    return true;
}

// The button is disabled while saving so a double click cannot add the record twice
async function submitRecord(e, name, id, record) {
    e.submitter.disabled = true;
    const saved = await sync(id ? "PUT" : "POST", id ? `${name}/${id}` : name, record);
    e.submitter.disabled = false;
    return saved;
}

// ==========================================
// CHART INSTANCES
// ==========================================

let chartInstances = {};

// ==========================================
// INITIALIZATION AND EVENT LISTENERS
// ==========================================

document.addEventListener("DOMContentLoaded", () => {
    // 1. Initialize Icons
    lucide.createIcons();

    // 2. Set Up Date
    updateHeaderDate();
    setInterval(updateHeaderDate, 60000); // update every minute

    // 4. Load data from the database and render all panels
    if (shareToken) document.body.classList.add("read-only");
    sync("GET", shareToken ? `share/${encodeURIComponent(shareToken)}` : "data");

    // 5. Setup Listeners
    setupTabNavigation();
    setupSubTabNavigation();
    setupThemeToggle(renderCharts);
    setupModals();
    setupForms();
    setupTargetFilter(renderTargets);
    setupSidebarToggle();
    // Chart.js sizes the axes with the font it has; redraw once Inter is in, or the first digits get cut off
    document.fonts.ready.then(renderCharts);
});

// ==========================================
// NAVIGATION
// ==========================================

function setupTabNavigation() {
    // Charts drawn while hidden have no size, so redraw when the overview shows
    const showTab = setupTabs(tab => tab === "overview" && renderCharts());

    // Overview Metric Tiles Quick Jumps
    const gotoLinks = document.querySelectorAll("[data-goto]");
    gotoLinks.forEach(link => {
        link.addEventListener("click", () => {
            const dest = link.getAttribute("data-goto");
            
            if (dest === "manual" || dest === "performance") {
                document.querySelector(`[data-subtab="${dest}"]`).click();
                showTab("activities");
            } else {
                showTab(dest);
            }
        });
    });
}

function setupSubTabNavigation() {
    const subTabBtns = document.querySelectorAll(".sub-tab");
    const subPanels = document.querySelectorAll(".subtab-panel");

    subTabBtns.forEach(btn => {
        btn.addEventListener("click", () => {
            const subtabId = btn.getAttribute("data-subtab");

            subTabBtns.forEach(b => {
                b.classList.toggle("active", b === btn);
                b.setAttribute("aria-pressed", b === btn);
            });

            subPanels.forEach(panel => {
                panel.classList.remove("active");
                if (panel.id === `subtab-${subtabId}`) {
                    panel.classList.add("active");
                }
            });

            // Adjust Add button context
            const addBtnText = document.getElementById("add-btn-text");
            if (addBtnText) {
                addBtnText.innerText = subtabId === "manual" ? "Add Release" : "Add Project";
            }
        });
    });
}

// ==========================================
// RENDER LOGIC
// ==========================================

function renderAll() {
    renderOverview();
    renderManualTable();
    renderPerformanceTable();
    labelCells();
    renderTargets();
    renderCharts();
}

function renderOverview() {
    // 1. Manual Testing Card Calculation
    const manualReleasesCount = state.manual.length;
    const totalJira = state.manual.reduce((sum, item) => sum + parseInt(item.jira || 0), 0);
    const totalCases = state.manual.reduce((sum, item) => sum + parseInt(item.cases || 0), 0);
    const totalBugs = state.manual.reduce((sum, item) => sum + parseInt(item.bugs || 0), 0);
    const totalSit = state.manual.reduce((sum, item) => sum + parseInt(item.sit || 0), 0);
    const totalBat = state.manual.reduce((sum, item) => sum + parseInt(item.bat !== undefined ? item.bat : (item.pat || 0)), 0);
    const totalRegression = state.manual.reduce((sum, item) => sum + parseInt(item.regression || 0), 0);

    document.getElementById("manual-overview-title").innerText = `${manualReleasesCount} Release${manualReleasesCount !== 1 ? 's' : ''} Active`;
    document.getElementById("manual-total-jira").innerText = totalJira.toLocaleString();
    document.getElementById("manual-total-cases").innerText = totalCases.toLocaleString();
    document.getElementById("manual-total-bugs").innerText = totalBugs.toLocaleString();
    document.getElementById("manual-total-sit").innerText = totalSit.toLocaleString();
    document.getElementById("manual-total-bat").innerText = totalBat.toLocaleString();
    document.getElementById("manual-total-regression").innerText = totalRegression.toLocaleString();

    // 2. Performance Testing Card Calculation
    const perfProjectsCount = state.performance.length;
    const totalScripts = state.performance.reduce((sum, item) => sum + parseInt(item.scripts || 0), 0);
    const totalLoads = state.performance.reduce((sum, item) => sum + parseInt(item.loadTests || 0), 0);
    const passedDryRuns = state.performance.filter(item => item.dryRun === "Passed").length;
    const dryRunPercent = perfProjectsCount > 0 ? Math.round((passedDryRuns / perfProjectsCount) * 100) : 0;

    document.getElementById("performance-overview-title").innerText = `${perfProjectsCount} Project${perfProjectsCount !== 1 ? 's' : ''}`;
    document.getElementById("perf-total-scripts").innerText = totalScripts.toLocaleString();
    document.getElementById("perf-total-loads").innerText = totalLoads.toLocaleString();
    document.getElementById("perf-dry-percent").innerText = `${dryRunPercent}%`;

    const filled = key => `${state.performance.filter(item => item[key].trim()).length}/${perfProjectsCount}`;
    document.getElementById("perf-reports-count").innerText = filled("reports");
    document.getElementById("perf-recs-count").innerText = filled("recommendations");

    // 3. Targets Progress Card Calculation
    const totalTargets = state.targets.length;
    const completedTargets = state.targets.filter(t => t.completed).length;
    const targetPercent = totalTargets > 0 ? Math.round((completedTargets / totalTargets) * 100) : 0;
    
    document.getElementById("target-progress-bar").style.width = `${targetPercent}%`;
    document.getElementById("target-percent-text").innerText = `${targetPercent}% Completed`;
    document.getElementById("target-ratio-text").innerText = `${completedTargets} / ${totalTargets} Targets`;

    const nextMilestoneSpan = document.getElementById("target-next-milestone");
    const pendingTargets = state.targets.filter(t => !t.completed).sort((a,b) => new Date(a.date) - new Date(b.date));
    if (pendingTargets.length > 0) {
        nextMilestoneSpan.innerText = pendingTargets[0].title;
    } else {
        nextMilestoneSpan.innerText = "All targets completed!";
    }
}

function renderManualTable() {
    const tbody = document.getElementById("manual-table-body");
    tbody.innerHTML = "";

    if (state.manual.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" class="empty-note">No manual testing activities recorded yet.${shareToken ? "" : ' Click "Add Release" to start.'}</td></tr>`;
        return;
    }

    state.manual.forEach((item, index) => {
        const tr = document.createElement("tr");
        tr.dataset.row = "";
        tr.innerHTML = `
            <td class="table-release-name ${wrapClass(item.release)}">${escapeHTML(item.release)}</td>
            <td><span class="badge badge-info">${item.jira.toLocaleString()} Jiras</span></td>
            <td><strong>${item.cases.toLocaleString()}</strong></td>
            <td><span class="badge ${item.bugs > 0 ? 'badge-danger' : 'badge-success'}">${item.bugs.toLocaleString()} Bugs</span></td>
            <td>${item.sit.toLocaleString()}</td>
            <td>${item.bat.toLocaleString()}</td>
            <td>${item.regression.toLocaleString()}</td>
            <td class="actions-col">
                <div class="action-btns">
                    <button class="btn-icon btn-edit" data-action="editManual" data-id="${index}" title="Edit release details" aria-label="Edit ${escapeHTML(item.release)}">
                        <i data-lucide="edit-3"></i>
                    </button>
                    <button class="btn-icon btn-delete" data-action="deleteManual" data-id="${index}" title="Delete release record" aria-label="Delete ${escapeHTML(item.release)}">
                        <i data-lucide="trash-2"></i>
                    </button>
                </div>
            </td>
        `;
        tbody.appendChild(tr);
    });

    lucide.createIcons();
}

function renderPerformanceTable() {
    const tbody = document.getElementById("performance-table-body");
    tbody.innerHTML = "";

    if (state.performance.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" class="empty-note">No performance projects recorded yet.${shareToken ? "" : ' Click "Add Project" to start.'}</td></tr>`;
        return;
    }

    state.performance.forEach((item, index) => {
        let dryBadgeClass = "badge-info";
        if (item.dryRun === "Passed") dryBadgeClass = "badge-success";
        else if (item.dryRun === "Failed") dryBadgeClass = "badge-danger";
        else dryBadgeClass = "badge-warning";

        const tr = document.createElement("tr");
        tr.dataset.row = "";
        tr.innerHTML = `
            <td class="table-release-name ${wrapClass(item.project)}">${escapeHTML(item.project)}</td>
            <td><strong>${item.scripts.toLocaleString()} APIs</strong></td>
            <td>${item.testData.toLocaleString()} records</td>
            <td><span class="badge ${dryBadgeClass}">${item.dryRun}</span></td>
            <td><span class="badge badge-info">${item.loadTests.toLocaleString()} Runs</span></td>
            <td>
                <button type="button" class="view-btn" data-action="viewReports" data-id="${index}" aria-label="View report for ${escapeHTML(item.project)}">
                    <i data-lucide="file-text"></i> View Report
                </button>
            </td>
            <td>
                <button type="button" class="view-btn" data-action="viewRecommendations" data-id="${index}" aria-label="Recommendations for ${escapeHTML(item.project)}">
                    <i data-lucide="lightbulb"></i> Recommendations
                </button>
            </td>
            <td class="actions-col">
                <div class="action-btns">
                    <button class="btn-icon btn-edit" data-action="editPerformance" data-id="${index}" title="Edit project details" aria-label="Edit ${escapeHTML(item.project)}">
                        <i data-lucide="edit-3"></i>
                    </button>
                    <button class="btn-icon btn-delete" data-action="deletePerformance" data-id="${index}" title="Delete project record" aria-label="Delete ${escapeHTML(item.project)}">
                        <i data-lucide="trash-2"></i>
                    </button>
                </div>
            </td>
        `;
        tbody.appendChild(tr);
    });

    lucide.createIcons();
}

function renderTargets() {
    renderTargetCards(state.targets);
}

// ==========================================
// CHARTS LOGIC
// ==========================================

function renderCharts() {
    const { v, series } = chartColors();
    const draw = (id, make) => {
        chartInstances[id]?.destroy();
        chartInstances[id] = make(document.getElementById(id));
    };

    // Manual testing. "11.5 Release" and "Release 4: Payments" become "11.5" and "4: Payments" on the axis
    const releases = state.manual.map(m => m.release.replace(/^\s*Release\s+|\s+Release\s*$/gi, ''));
    draw('manualExecChart', c => barChart(c, releases, [
        { label: 'Test Cases', data: state.manual.map(m => m.cases), backgroundColor: series(0) },
        { label: 'SIT Env', data: state.manual.map(m => m.sit !== undefined ? m.sit : m.cases), backgroundColor: series(1) },
        { label: 'BAT Env', data: state.manual.map(m => m.bat !== undefined ? m.bat : (m.pat !== undefined ? m.pat : m.cases)), backgroundColor: series(2) }
    ], {
        yTitle: 'Tests',
        integers: true,
        tooltip: { footer: items => items.length ? `Regression: ${state.manual[items[0].dataIndex].regression}` : '' }
    }));
    draw('manualBugsChart', c => barChart(c, releases, [
        { label: 'Bugs', data: state.manual.map(m => m.bugs), backgroundColor: v('--series-bugs') }
    ], { yTitle: 'Bugs', integers: true }));
    draw('manualBugsPie', c => pieChart(c, releases, state.manual.map(m => m.bugs), 'bugs'));

    // Performance testing
    const projects = state.performance.map(p => p.project);
    draw('perfWorkChart', c => barChart(c, projects, [
        { label: 'Scripts / APIs', data: state.performance.map(p => p.scripts), backgroundColor: series(0) },
        { label: 'Load Tests Run', data: state.performance.map(p => p.loadTests), backgroundColor: series(1) }
    ], { yTitle: 'Count', integers: true }));
    draw('perfDataChart', c => barChart(c, projects, [
        { label: 'Test Data Records', data: state.performance.map(p => p.testData), backgroundColor: series(2) }
    ], { yTitle: 'Records', integers: true }));
    draw('perfLoadPie', c => pieChart(c, projects, state.performance.map(p => p.loadTests), 'load tests'));
}

// ==========================================
// ACTIONS AND MODALS
// ==========================================

function setupModals() {
    // Add record button setup
    const addBtn = document.getElementById("add-activity-btn");
    if (addBtn) {
        addBtn.addEventListener("click", () => {
            // Find which subtab is active
            const activeSubtab = document.querySelector(".sub-tab.active").getAttribute("data-subtab");
            
            if (activeSubtab === "manual") {
                openManualModal();
            } else {
                openPerformanceModal();
            }
        });
    }
}

function openManualModal(editIndex = null) {
    const title = document.getElementById("manual-modal-title");
    const form = document.getElementById("manual-form");
    
    // Reset Form
    form.reset();
    document.getElementById("manual-edit-id").value = "";

    if (editIndex !== null) {
        title.innerText = "Edit Manual Testing Activity";
        const item = state.manual[editIndex];
        
        document.getElementById("manual-edit-id").value = item.id;
        document.getElementById("manual-release").value = item.release;
        document.getElementById("manual-jira").value = item.jira;
        document.getElementById("manual-cases").value = item.cases;
        document.getElementById("manual-bugs").value = item.bugs;
        document.getElementById("manual-sit").value = item.sit !== undefined ? item.sit : item.cases;
        document.getElementById("manual-bat").value = item.bat !== undefined ? item.bat : (item.pat !== undefined ? item.pat : item.cases);
        document.getElementById("manual-regression").value = item.regression;
    } else {
        title.innerText = "Add Manual Testing Activity";
    }

    openModal("manual-modal");
}

function openPerformanceModal(editIndex = null) {
    const title = document.getElementById("performance-modal-title");
    const form = document.getElementById("performance-form");

    // Reset Form
    form.reset();
    document.getElementById("performance-edit-id").value = "";

    if (editIndex !== null) {
        title.innerText = "Edit Performance Testing Activity";
        const item = state.performance[editIndex];

        document.getElementById("performance-edit-id").value = item.id;
        document.getElementById("perf-project").value = item.project;
        document.getElementById("perf-scripts").value = item.scripts;
        document.getElementById("perf-testdata").value = item.testData;
        document.getElementById("perf-dryrun").value = item.dryRun;
        document.getElementById("perf-loadtests").value = item.loadTests;
        document.getElementById("perf-reports").value = item.reports;
        document.getElementById("perf-recs").value = item.recommendations;
    } else {
        title.innerText = "Add Performance Testing Activity";
    }

    openModal("performance-modal");
}

function setupForms() {
    // 1. Manual Testing Activity Submit
    const manualForm = document.getElementById("manual-form");
    if (manualForm) {
        manualForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            
            const editId = document.getElementById("manual-edit-id").value;
            const record = {
                release: document.getElementById("manual-release").value,
                jira: parseInt(document.getElementById("manual-jira").value),
                cases: parseInt(document.getElementById("manual-cases").value),
                bugs: parseInt(document.getElementById("manual-bugs").value),
                sit: parseInt(document.getElementById("manual-sit").value),
                bat: parseInt(document.getElementById("manual-bat").value),
                regression: parseInt(document.getElementById("manual-regression").value)
            };

            if (await submitRecord(e, "manual", editId, record)) {
                closeModal("manual-modal");
            }
        });
    }

    // 2. Performance Testing Activity Submit
    const performanceForm = document.getElementById("performance-form");
    if (performanceForm) {
        performanceForm.addEventListener("submit", async (e) => {
            e.preventDefault();

            const editId = document.getElementById("performance-edit-id").value;
            const record = {
                project: document.getElementById("perf-project").value,
                scripts: parseInt(document.getElementById("perf-scripts").value),
                testData: parseInt(document.getElementById("perf-testdata").value),
                dryRun: document.getElementById("perf-dryrun").value,
                loadTests: parseInt(document.getElementById("perf-loadtests").value),
                reports: document.getElementById("perf-reports").value,
                recommendations: document.getElementById("perf-recs").value
            };

            if (await submitRecord(e, "performance", editId, record)) {
                closeModal("performance-modal");
            }
        });
    }

    // 3. New Target Form Submit
    const targetForm = document.getElementById("new-target-form");
    if (targetForm) {
        targetForm.addEventListener("submit", async (e) => {
            e.preventDefault();

            const newTarget = {
                title: document.getElementById("target-title").value,
                category: document.getElementById("target-category").value,
                date: document.getElementById("target-date").value,
                completed: false
            };

            if (await submitRecord(e, "targets", null, newTarget)) targetForm.reset();
        });
    }
}

// Buttons inside rendered rows. Inline onclick= would be blocked by the page's Content-Security-Policy
const ROW_ACTIONS = ["editManual", "deleteManual", "editPerformance", "deletePerformance", "viewReports", "viewRecommendations", "deleteTarget"];
document.addEventListener("click", e => {
    const el = e.target.closest("[data-action]");
    if (el && ROW_ACTIONS.includes(el.dataset.action)) window[el.dataset.action](Number(el.dataset.id));
});
document.addEventListener("change", e => {
    if (e.target.dataset.action === "toggleTarget") toggleTarget(Number(e.target.dataset.id));
});

window.editManual = function(index) {
    openManualModal(index);
};

window.deleteManual = async function(index) {
    if (await ask(`Delete the manual testing activity "${state.manual[index].release}"?`, "Delete")) {
        sync("DELETE", `manual/${state.manual[index].id}`);
    }
};

window.editPerformance = function(index) {
    openPerformanceModal(index);
};

window.deletePerformance = async function(index) {
    if (await ask(`Delete the performance testing activity "${state.performance[index].project}"?`, "Delete")) {
        sync("DELETE", `performance/${state.performance[index].id}`);
    }
};

// Escaped text whose web addresses are clickable. Split first, so escaping can't change an address
function linkify(text) {
    return text.split(/(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)])/).map((part, i) => i % 2
        ? `<a href="${escapeHTML(part)}" target="_blank" rel="noopener noreferrer">${escapeHTML(part)}</a>`
        : escapeHTML(part)).join("");
}

// Lines starting with "- " become a bullet list, other lines paragraphs
function textToHTML(text) {
    let html = "", inList = false;
    text.split("\n").forEach(line => {
        const item = line.match(/^\s*-\s+(.*)/);
        if (Boolean(item) !== inList) html += item ? "<ul>" : "</ul>";
        inList = Boolean(item);
        if (item) html += `<li>${linkify(item[1])}</li>`;
        else if (line.trim()) html += `<p>${linkify(line)}</p>`;
    });
    return html + (inList ? "</ul>" : "");
}

window.viewReports = function(index) {
    const item = state.performance[index];
    const content = `
        <div class="view-item">
            <h4>Performance Analysis for ${escapeHTML(item.project)}</h4>
            ${textToHTML(item.reports)}
            <ul>
                <li><strong>Associated APIs/Scripts:</strong> ${item.scripts}</li>
                <li><strong>Generated Test Data Volume:</strong> ${item.testData.toLocaleString()} records</li>
                <li><strong>Dry Run Status:</strong> ${item.dryRun}</li>
                <li><strong>Total Load Iterations:</strong> ${item.loadTests}</li>
            </ul>
        </div>
    `;
    openViewerModal(`Reports: ${item.project}`, content);
};

window.viewRecommendations = function(index) {
    const item = state.performance[index];
    const rawRecs = (item.recommendations || "").trim();
    
    let content = "";
    if (rawRecs) {
        content = `
            <div class="view-item">
                <h4>Optimizations for ${escapeHTML(item.project)}</h4>
                <p>Based on performance metrics under peak loads, the following updates are recommended:</p>
                ${textToHTML(rawRecs)}
            </div>
        `;
    } else {
        content = `
            <p class="empty-note">No recommendations recorded for ${escapeHTML(item.project)} yet.</p>
        `;
    }
    openViewerModal(`Recommendations: ${item.project}`, content);
};

function openViewerModal(title, bodyHTML) {
    document.getElementById("viewer-modal-title").innerText = title;
    document.getElementById("viewer-modal-content").innerHTML = bodyHTML;
    openModal("viewer-modal");
}

window.toggleTarget = async function(id) {
    const target = state.targets.find(t => t.id === id);
    // On failure, redraw so the checkbox goes back to what the database holds
    if (!await sync("PUT", `targets/${id}`, { completed: !target.completed })) renderTargets();
};

window.deleteTarget = async function(id) {
    if (await ask("Delete this target?", "Delete")) {
        sync("DELETE", `targets/${id}`);
    }
};
