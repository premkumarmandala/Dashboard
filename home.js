// Home page: project cards, new projects, share links and logging out

const themes = ["lightblue", "dark", "light"];
let theme = localStorage.getItem("qa_dashboard_theme") || "lightblue";
const applyTheme = () => document.body.className = `${theme}-theme`;
applyTheme();
document.getElementById("theme-toggle").onclick = () => {
    theme = themes[(themes.indexOf(theme) + 1) % themes.length];
    localStorage.setItem("qa_dashboard_theme", theme);
    applyTheme();
};

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
let data = { projects: [], tables: [] };
let sharing = null; // the project whose share window is open: "qa" or a project id
const closeModals = () => document.querySelectorAll(".modal-overlay").forEach(m => m.classList.remove("active"));

async function api(method, path, body) {
    try {
        const res = await fetch(`/api/${path}`, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
        if (res.status === 401) { // the login ran out, or the server restarted
            location.href = "/login.html";
            return;
        }
        const json = await res.json();
        if (!res.ok) throw new Error(json.error);
        return Object.assign(data, json);
    } catch (err) {
        alert(`Database request failed: ${err.message}\n\nCheck that server.py is running and the page is open at http://127.0.0.1:8000`);
    }
}

function render() {
    document.querySelectorAll(".user-project").forEach(el => el.remove());
    const plus = $("add-project");
    data.projects.forEach((p, i) => {
        const count = data.tables.filter(t => t.projectId === p.id).length;
        plus.insertAdjacentHTML("beforebegin", `
            <div class="project-wrap user-project">
                <a class="metric-card project-card" href="/project.html?id=${p.id}">
                    <div class="card-header">
                        <div class="icon-wrapper"><i data-lucide="folder"></i></div>
                        <span class="card-tag">Project ${i + 2}</span>
                    </div>
                    <h3>${esc(p.name)}</h3>
                    <p>${count} table${count === 1 ? "" : "s"}</p>
                </a>
                <div class="card-buttons">
                    <button class="btn-icon" data-share="${p.id}" title="Share (view only)" aria-label="Share ${esc(p.name)}"><i data-lucide="share-2"></i></button>
                    <button class="btn-icon btn-delete" data-delete="${p.id}" title="Delete project" aria-label="Delete project ${esc(p.name)}">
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
    if (!info) return closeModals();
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
            : "The link works while server.py and your tunnel are running.";
}

function openShare(id) {
    sharing = id;
    if (!shareInfo(id)?.token) return alert("Share links need the newest database tables. Run db/schema.sql again (see README).");
    renderShare();
    $("share-modal").classList.add("active");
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
    if (confirm("Make a new link? The current link stops working for everyone who has it.")
        && await api("POST", "share-link", { project: sharing, reset: true })) renderShare();
};

$("project-grid").addEventListener("click", async e => {
    const share = e.target.closest("[data-share]");
    if (share) return openShare(share.dataset.share === "qa" ? "qa" : Number(share.dataset.share));
    const del = e.target.closest("[data-delete]");
    if (!del) return;
    const name = data.projects.find(p => p.id == del.dataset.delete).name;
    if (confirm(`Delete project "${name}" with all its tables and rows? This cannot be undone.`)
        && await api("DELETE", `projects/${del.dataset.delete}`)) render();
});

$("add-project").onclick = () => {
    $("project-form").reset();
    $("project-modal").classList.add("active");
    $("project-name").focus();
};
document.querySelectorAll("[data-close]").forEach(b => b.onclick = closeModals);
document.addEventListener("keydown", e => e.key === "Escape" && closeModals());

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
