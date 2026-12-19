// Logs in, then goes back to the page that asked for it
document.body.className = `${localStorage.getItem("qa_dashboard_theme") || "lightblue"}-theme`;

document.getElementById("login-form").onsubmit = async e => {
    e.preventDefault();
    e.submitter.disabled = true;
    const error = document.getElementById("login-error");
    try {
        const res = await fetch("/api/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: document.getElementById("password").value })
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error);
        const next = new URLSearchParams(location.search).get("next") || "/";
        // Only a path on this site, so a crafted link can't send you to another website after logging in
        location.href = /^\/(?![\/\\])/.test(next) ? next : "/";
    } catch (err) {
        error.innerText = err.message;
        e.submitter.disabled = false;
    }
};
