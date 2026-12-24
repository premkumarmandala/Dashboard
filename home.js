// Home page: project cards, new and renamed projects, and share links (theme.js holds the shared helpers)

setupThemeToggle();

const $ = id => document.getElementById(id);
let data = { projects: [], tables: [] };
let renaming = null; // the project being renamed; null while the project window creates one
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
                    <button class="btn-icon" data-rename="${p.id}" title="Rename project" aria-label="Rename project ${escapeHTML(p.name)}"><i data-lucide="edit-3"></i></button>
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
    $("share-warning").innerText = info.expires && info.expires < today()
        ? `This link stopped working after ${formatDate(info.expires)}. Change or clear the date to turn it back on.`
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

$("copy-link").onclick = async e => {
    const button = e.target;
    try {
        await navigator.clipboard.writeText($("share-link").value);
        button.innerText = "Copied!";
        setTimeout(() => button.innerText = "Copy", 2000);
    } catch { // the browser blocked it
        $("share-link").select();
        toast("Press Ctrl+C to copy the link");
    }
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
    const rename = e.target.closest("[data-rename]");
    if (rename) return openProjectModal(data.projects.find(p => p.id == rename.dataset.rename));
    const del = e.target.closest("[data-delete]");
    if (!del) return;
    const name = data.projects.find(p => p.id == del.dataset.delete).name;
    if (await ask(`Delete project "${name}" with all its tables and rows? This cannot be undone.`, "Delete")
        && await api("DELETE", `projects/${del.dataset.delete}`)) keepFocus(render);
});

// project: the one to rename, or nothing to create one
function openProjectModal(project) {
    renaming = project ?? null;
    $("project-modal-title").innerText = project ? "Rename Project" : "New Project";
    $("project-submit").innerText = project ? "Save" : "Create Project";
    $("project-name").value = project?.name ?? "";
    openModal("project-modal");
}

$("add-project").onclick = () => openProjectModal();

$("project-form").onsubmit = async e => {
    e.preventDefault();
    e.submitter.disabled = true;
    const name = $("project-name").value.trim();
    const saved = name && await api(renaming ? "PUT" : "POST", renaming ? `projects/${renaming.id}` : "projects", { name });
    e.submitter.disabled = false;
    if (!saved) return;
    if (renaming) {
        render();
        return closeModal("project-modal");
    }
    // The newest project has the highest id
    location.href = `/project.html?id=${Math.max(...saved.projects.map(p => p.id))}`;
};

lucide.createIcons(); // the fixed buttons get their icons even if the database is down
api("GET", "data").then(d => d && render());
