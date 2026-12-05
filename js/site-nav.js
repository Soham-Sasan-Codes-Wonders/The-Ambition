(() => {
    if (document.querySelector(".site-header")) return;

    const currentPage = window.location.pathname.split("/").pop();
    const header = document.createElement("header");
    header.className = "site-header";
    header.innerHTML = `
        <a class="site-brand" href="main.html">
            <span class="site-brand-mark" aria-hidden="true">SS</span>
            <span>Soham Sasan</span>
        </a>
        <button class="site-menu-toggle" type="button" aria-expanded="false" aria-controls="site-navigation" aria-label="Open navigation">
            <span aria-hidden="true">☰</span>
        </button>
        <nav class="site-navigation" id="site-navigation" aria-label="Main navigation">
            <a href="main.html" data-page="main.html">Home</a>
            <a href="main.html#experience">Experience</a>
            <a href="riskModel.html" data-page="riskModel.html">AI Risk Model</a>
            <a href="codingProjects.html" data-page="codingProjects.html">Projects</a>
            <a href="aboutMe.html" data-page="aboutMe.html">About</a>
            <a href="lab.html" data-page="lab.html">Lab</a>
            <a class="site-nav-cta" href="main.html#resume">Resume</a>
        </nav>
        <button class="site-theme-toggle" type="button" aria-pressed="false" aria-label="Switch to dark theme">
            <span aria-hidden="true">◐</span>
        </button>
    `;
    document.body.prepend(header);

    header.querySelectorAll("[data-page]").forEach((link) => {
        if (link.dataset.page === currentPage) {
            link.setAttribute("aria-current", "page");
        }
    });

    function applyTheme(mode) {
        const isDark = mode === "dark";
        document.body.classList.toggle("dark-mode", isDark);
        document.dispatchEvent(new CustomEvent("themechange", { detail: { isDark } }));
        const themeToggle = header.querySelector(".site-theme-toggle");
        if (themeToggle) {
            themeToggle.setAttribute("aria-pressed", String(isDark));
            themeToggle.setAttribute("aria-label", `Switch to ${isDark ? "light" : "dark"} theme`);
        }
    }

    applyTheme(localStorage.getItem("themeMode") || "light");

    const toggle = header.querySelector(".site-menu-toggle");
    const navigation = header.querySelector(".site-navigation");
    const themeToggle = header.querySelector(".site-theme-toggle");

    themeToggle?.addEventListener("click", () => {
        const nextMode = document.body.classList.contains("dark-mode") ? "light" : "dark";
        localStorage.setItem("themeMode", nextMode);
        applyTheme(nextMode);
    });

    window.addEventListener("storage", (event) => {
        if (event.key === "themeMode") applyTheme(event.newValue || "light");
    });

    toggle.addEventListener("click", () => {
        const isOpen = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", String(!isOpen));
        toggle.setAttribute("aria-label", isOpen ? "Open navigation" : "Close navigation");
        navigation.classList.toggle("is-open", !isOpen);
    });

    navigation.addEventListener("click", (event) => {
        if (event.target.closest("a")) {
            navigation.classList.remove("is-open");
            toggle.setAttribute("aria-expanded", "false");
            toggle.setAttribute("aria-label", "Open navigation");
        }
    });

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            navigation.classList.remove("is-open");
            toggle.setAttribute("aria-expanded", "false");
            toggle.setAttribute("aria-label", "Open navigation");
        }
    });
})();
