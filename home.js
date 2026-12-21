// Home page: project cards, new projects, share links and logging out (theme.js holds the shared helpers)

setupThemeToggle();

const $ = id => document.getElementById(id);
let data = { projects: [], tables: [] };
let sharing = null; // the project whose share window is open: "qa" or a project id

async function api(method, path, body) {
    const json = await apiCall(method, path, body);
    return json && Object.assign(data, json);
}

function render() {
    document.querySelectorAll(".user-project").forEach(el => el.remove());
    const plus = $("add-project");
    data.projects.forEach(p => {
        const count = data.tables.filter(t => t.projectId === p.id).length;
        plus.insertAdjacentHTML("beforebegin", `
            <div class="project-wrap user-project">
                <a class="metric-card project-card" href="/project.html?id=${p.id}">
                    <div class="card-header">
                        <div class="icon-wrapper"><i data-lucide="folder"></i></div>
                        <span class="card-tag">Project</span>
                    </div>
                    <h3>${escapeHTML(p.name)}</h3>
                    <p>${count} table${count === 1 ? "" : "s"}</p>
                </a>
                <div class="card-buttons">
                    <button class="btn-icon" data-share="${p.id}" title="Share (view only)" aria-label="Share ${escapeHTML(p.name)}"><i data-lucide="share-2"></i></button>
                    <button class="btn-icon btn-delete" data-delete="${p.id}" title="Delete project" aria-label="Delete project ${escapeHTML(p.name)}">
                        <i data-lucide="trash-2"></i>
                    </button>
                </div>
            </div>`);
    });
    lucide.createIcons();
}

function shareInfo(id) {
    if (id === "qa") return { name: "QA Dashboard", page: "qa.html", token: data.qaShareToken, expires: data.qaShareExpires };
    const p = data.projects.find(p => p.id === id);
    return p && { name: p.name, page: "project.html", token: p.shareToken, expires: p.shareExpires };
}

function renderShare() {
    const info = shareInfo(sharing);
    if (!info) return closeModal("share-modal");
    const link = `${data.shareUrl}/${info.page}?share=${info.token}`;
    $("share-title").innerText = `Share: ${info.name}`;
    $("share-link").value = link;
    $("open-link").href = link;
    $("copy-link").innerText = "Copy";
    $("share-expires").value = info.expires || "";
    const today = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, like the date input
    $("share-warning").innerText = info.expires && info.expires < today
        ? `This link stopped working after ${info.expires}. Change or clear the date to turn it back on.`
        : data.shareUrl.startsWith("http://127.0.0.1")
            ? "This link only works on this computer until you set SHARE_URL to your tunnel's address (see README)."
            : "The link works while this dashboard is online.";
}

function openShare(id) {
    sharing = id;
    if (!shareInfo(id)?.token) return notify("Share links need the newest database tables. Run db/schema.sql again (see README).");
    renderShare();
    openModal("share-modal");
    $("share-link").select();
}

$("copy-link").onclick = e => {
    const input = $("share-link");
    navigator.clipboard.writeText(input.value).then(() => e.target.innerText = "Copied!", () => input.select());
};

$("share-expires").onchange = async e => {
    if (await api("POST", "share-link", { project: sharing, expires: e.target.value || null })) renderShare();
};

$("reset-link").onclick = async () => {
    if (await ask("Make a new link? The current link stops working for everyone who has it.", "Make new link")
        && await api("POST", "share-link", { project: sharing, reset: true })) renderShare();
};

$("project-grid").addEventListener("click", async e => {
    const share = e.target.closest("[data-share]");
    if (share) return openShare(share.dataset.share === "qa" ? "qa" : Number(share.dataset.share));
    const del = e.target.closest("[data-delete]");
    if (!del) return;
    const name = data.projects.find(p => p.id == del.dataset.delete).name;
    if (await ask(`Delete project "${name}" with all its tables and rows? This cannot be undone.`, "Delete")
        && await api("DELETE", `projects/${del.dataset.delete}`)) render();
});

$("add-project").onclick = () => {
    $("project-form").reset();
    openModal("project-modal");
};

$("project-form").onsubmit = async e => {
    e.preventDefault();
    e.submitter.disabled = true;
    const name = $("project-name").value.trim();
    const saved = name && await api("POST", "projects", { name });
    e.submitter.disabled = false;
    // The newest project has the highest id
    if (saved) location.href = `/project.html?id=${Math.max(...saved.projects.map(p => p.id))}`;
};

$("logout").onclick = async () => {
    await fetch("/api/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    location.href = "/login.html";
};

lucide.createIcons(); // the fixed buttons get their icons even if the database is down
api("GET", "data").then(d => d && render());
