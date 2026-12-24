// Logs in, then goes back to the page that asked for it (theme.js already set the theme)

document.getElementById("show-password").onchange = e =>
    document.getElementById("password").type = e.target.checked ? "text" : "password";

document.getElementById("login-form").onsubmit = async e => {
    e.preventDefault();
    e.submitter.disabled = true;
    e.submitter.innerText = "Logging in\u2026";
    const error = document.getElementById("login-error");
    error.innerText = "";
    try {
        const res = await fetch("/api/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: document.getElementById("password").value })
        });
        const json = await res.json().catch(() => ({})); // a proxy's error page is not JSON
        if (!res.ok) throw new Error(json.error || `The server answered with error ${res.status}. Try again in a minute.`);
        const next = new URLSearchParams(location.search).get("next") || "/";
        // Only a path on this site, so a crafted link can't send you to another website after logging in
        location.href = /^\/(?![\/\\])/.test(next) ? next : "/";
    } catch (err) {
        error.innerText = err.message;
        e.submitter.disabled = false;
        e.submitter.innerText = "Log in";
    }
};
