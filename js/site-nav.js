/* Shared header, skip link, footer (when a page has none) and theme toggle.
   Styles live in css-section/site.css (.site-header, .site-footer, .skip-link).
   Dispatches a "themechange" CustomEvent ({ detail: { isDark } }) on document. */
(() => {
    if (document.querySelector(".site-header")) return;

    const FONT_HREF = "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:ital,wght@0,400;0,500;0,600;1,400&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;0,8..60,700;1,8..60,400&display=swap";

    // Safety net: load the site fonts on pages whose <head> doesn't link them.
    if (!document.querySelector('link[href*="IBM+Plex+Sans"]')) {
        const fontLink = document.createElement("link");
        fontLink.rel = "stylesheet";
        fontLink.href = FONT_HREF;
        document.head.appendChild(fontLink);
    }

    const currentPage = window.location.pathname.split("/").pop() || "main.html";

    // Skip link to the main content (or the first heading on legacy pages).
    const skipTarget = document.querySelector("main") || document.querySelector("h1") || document.querySelector("#chat-interface");
    if (skipTarget) {
        if (!skipTarget.id) skipTarget.id = "content";
        if (!skipTarget.hasAttribute("tabindex")) skipTarget.setAttribute("tabindex", "-1");
        const skip = document.createElement("a");
        skip.className = "skip-link";
        skip.href = `#${skipTarget.id}`;
        skip.textContent = "Skip to content";
        document.body.prepend(skip);
    }

    const header = document.createElement("header");
    header.className = "site-header";
    header.innerHTML = `
        <div class="site-header-inner">
            <a class="site-brand" href="main.html">
                <span class="site-brand-name">Soham Sasan</span>
                <span class="site-brand-role">AI · Risk · Finance</span>
            </a>
            <nav class="site-navigation" id="site-navigation" aria-label="Main navigation">
                <a href="main.html" data-page="main.html">Home</a>
                <a href="main.html#experience">Experience</a>
                <a href="codingProjects.html" data-page="codingProjects.html">Projects</a>
                <a href="decoded.html" data-page="decoded.html">10-K Decoded</a>
                <a href="aboutMe.html" data-page="aboutMe.html">About</a>
                <a href="lab.html" data-page="lab.html">Lab</a>
                <a class="site-nav-cta" href="main.html#resume">Resume</a>
            </nav>
            <button class="site-theme-toggle" type="button" aria-pressed="false" aria-label="Dark theme">
                <span class="site-theme-toggle-mark" aria-hidden="true"></span>
                <span aria-hidden="true">Dark</span>
            </button>
            <button class="site-menu-toggle" type="button" aria-expanded="false" aria-controls="site-navigation">
                <span class="site-menu-label">Menu</span>
            </button>
        </div>
    `;
    const skipLink = document.querySelector(".skip-link");
    if (skipLink) skipLink.after(header);
    else document.body.prepend(header);

    header.querySelectorAll("[data-page]").forEach((link) => {
        if (link.dataset.page === currentPage) link.setAttribute("aria-current", "page");
    });

    // Footer for pages that don't include one in their markup (legacy pages).
    if (!document.querySelector(".rx-footer, .site-footer")) {
        const footer = document.createElement("footer");
        footer.className = "site-footer";
        footer.innerHTML = `
            <span>© ${new Date().getFullYear()} Soham Sasan · The Ambition</span>
            <nav aria-label="Footer">
                <a href="main.html">Home</a>
                <a href="codingProjects.html">Projects</a>
                <a href="lab.html">Lab</a>
                <a href="main.html#resume">Resume</a>
            </nav>
        `;
        document.body.appendChild(footer);
    }

    const toggle = header.querySelector(".site-menu-toggle");
    const toggleLabel = header.querySelector(".site-menu-label");
    const navigation = header.querySelector(".site-navigation");
    const themeToggle = header.querySelector(".site-theme-toggle");

    function applyTheme(mode) {
        const isDark = mode === "dark";
        document.body.classList.toggle("dark-mode", isDark);
        themeToggle.setAttribute("aria-pressed", String(isDark));
        document.dispatchEvent(new CustomEvent("themechange", { detail: { isDark } }));
    }

    let savedMode = "light";
    try {
        savedMode = localStorage.getItem("themeMode") || "light";
    } catch (error) {
        savedMode = "light";
    }
    applyTheme(savedMode);

    themeToggle.addEventListener("click", () => {
        const nextMode = document.body.classList.contains("dark-mode") ? "light" : "dark";
        try {
            localStorage.setItem("themeMode", nextMode);
        } catch (error) {
            /* storage unavailable: theme still applies for this page view */
        }
        applyTheme(nextMode);
    });

    window.addEventListener("storage", (event) => {
        if (event.key === "themeMode") applyTheme(event.newValue || "light");
    });

    function setMenu(open) {
        toggle.setAttribute("aria-expanded", String(open));
        toggleLabel.textContent = open ? "Close" : "Menu";
        navigation.classList.toggle("is-open", open);
    }

    toggle.addEventListener("click", () => {
        setMenu(toggle.getAttribute("aria-expanded") !== "true");
    });

    navigation.addEventListener("click", (event) => {
        if (event.target.closest("a")) setMenu(false);
    });

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && toggle.getAttribute("aria-expanded") === "true") {
            setMenu(false);
            toggle.focus();
        }
    });
})();
