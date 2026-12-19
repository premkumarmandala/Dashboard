// The saved theme of every page, applied first inside <body> before anything paints
document.body.className = `${localStorage.getItem("qa_dashboard_theme") || "lightblue"}-theme`;
