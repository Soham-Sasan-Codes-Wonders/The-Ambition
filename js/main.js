document.addEventListener("DOMContentLoaded", () => {
    const modeToggleButton = document.getElementById("modeToggle");
    const savedMode = localStorage.getItem("themeMode") || "light";
    const mapContainer = document.getElementById("weatherMapContainer");
    const mapStatus = document.getElementById("weatherMapStatus");
    let map;
    let lightLayer;
    let darkLayer;

    function applyMode(mode) {
        const isDark = mode === "dark";
        document.body.classList.toggle("dark-mode", isDark);
        if (modeToggleButton) {
            modeToggleButton.setAttribute("aria-pressed", String(isDark));
            modeToggleButton.textContent = isDark ? "Use light theme" : "Use dark theme";
        }
        if (map && lightLayer && darkLayer) {
            map.removeLayer(isDark ? lightLayer : darkLayer);
            (isDark ? darkLayer : lightLayer).addTo(map);
        }
    }

    applyMode(savedMode);
    document.addEventListener("themechange", (event) => {
        if (!map || !lightLayer || !darkLayer) return;
        const isDark = event.detail?.isDark;
        map.removeLayer(isDark ? lightLayer : darkLayer);
        (isDark ? darkLayer : lightLayer).addTo(map);
    });
    modeToggleButton?.addEventListener("click", () => {
        const nextMode = document.body.classList.contains("dark-mode") ? "light" : "dark";
        localStorage.setItem("themeMode", nextMode);
        applyMode(nextMode);
    });

    selectAndStoreFunFact();
    displayFunFactStaticallyOnPage();

    if (!mapContainer) return;
    if (typeof L === "undefined") {
        if (mapStatus) mapStatus.textContent = "The map library did not load. Check your connection and reload.";
        console.error("Weather map could not be initialized because Leaflet is unavailable.");
        return;
    }

    map = L.map(mapContainer).setView([20, 0], 2);
    const attribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';
    lightLayer = L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png", {
        attribution,
        subdomains: "abcd",
        maxZoom: 20
    });
    darkLayer = L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
        attribution,
        subdomains: "abcd",
        maxZoom: 20
    });
    const temperatureLayer = L.tileLayer(
        "https://ambition-proxy-server.onrender.com/api/weather-tile?layer=temp_new&z={z}&x={x}&y={y}",
        {
            attribution: 'Weather data &copy; <a href="https://openweathermap.org/">OpenWeatherMap</a>',
            opacity: 0.7
        }
    );
    const cloudsLayer = L.tileLayer(
        "https://ambition-proxy-server.onrender.com/api/weather-tile?layer=clouds_new&z={z}&x={x}&y={y}",
        {
            attribution: 'Weather data &copy; <a href="https://openweathermap.org/">OpenWeatherMap</a>',
            opacity: 0.6
        }
    );
    temperatureLayer.on("tileerror", () => {
        if (mapStatus) mapStatus.textContent = "The temperature layer is temporarily unavailable; the base map remains usable.";
    });
    lightLayer.on("tileerror", () => {
        if (mapStatus) mapStatus.textContent = "The street-map tiles are temporarily unavailable. Try the night map or reload later.";
    });
    darkLayer.on("tileerror", () => {
        if (mapStatus) mapStatus.textContent = "The night-map tiles are temporarily unavailable. Try the street map or reload later.";
    });
    cloudsLayer.on("tileerror", () => {
        if (mapStatus) mapStatus.textContent = "The cloud layer is temporarily unavailable; the base map remains usable.";
    });
    cloudsLayer.on("load", () => {
        if (mapStatus) mapStatus.textContent = "Cloud layer loaded. Use the map controls to explore temperature or switch layers.";
    });
    temperatureLayer.on("load", () => {
        if (mapStatus) mapStatus.textContent = "Temperature layer loaded. Use the map controls to explore clouds or switch layers.";
    });
    temperatureLayer.addTo(map);
    (document.body.classList.contains("dark-mode") ? darkLayer : lightLayer).addTo(map);

    L.control.layers(
        { "Street map": lightLayer, "Night map": darkLayer },
        { Temperature: temperatureLayer, Clouds: cloudsLayer },
        { collapsed: false }
    ).addTo(map);
    map.whenReady(() => window.setTimeout(() => map.invalidateSize(), 100));
    window.addEventListener("resize", () => map.invalidateSize());
});
