document.addEventListener('DOMContentLoaded', () => {
    const stockSymbols = {
        'dow-jones': { symbol: 'DIA', name: 'DOW Jones (DIA)' },        
        'sp-500': { symbol: 'SPY', name: 'S&P 500 (SPY)' },          
        'nasdaq': { symbol: 'QQQ', name: 'NASDAQ 100 (QQQ)' },      
    };

    const stockDataContainer = document.getElementById('stock-market-data-content');

    if (!stockDataContainer) {
        console.error('Stock market data container not found.');
        return;
    }
    stockDataContainer.innerHTML = '';
    if (typeof Chart === 'undefined') {
        stockDataContainer.textContent = 'Market charts could not load. Check your connection and reload this page.';
        console.error('Market charts could not be initialized because Chart.js is unavailable.');
        return;
    }
    const selectedKeys = ['dow-jones', 'sp-500', 'nasdaq'];
    const chartInstances = {};
    const chartStatuses = {};

    function getChartColors() {
        // Read the site.css design tokens so charts follow light/dark mode.
        // Fallbacks match the light-mode tokens in case the stylesheet fails.
        const styles = getComputedStyle(document.body);
        const token = (name, fallback) => styles.getPropertyValue(name).trim() || fallback;
        return {
            text: token('--muted', '#4e5966'),
            grid: token('--line', '#d8d1c2'),
            positive: token('--pos', '#1d6644'),
            negative: token('--neg', '#a23b2a')
        };
    }

    document.addEventListener('themechange', () => {
        const colors = getChartColors();
        Object.values(chartInstances).forEach((chart) => {
            chart.options.plugins.legend.labels.color = colors.text;
            chart.options.scales.x.ticks.color = colors.text;
            chart.options.scales.x.grid.color = colors.grid;
            chart.options.scales.y.ticks.color = colors.text;
            chart.options.scales.y.grid.color = colors.grid;
            const lastValue = chart.data.datasets[0].data.at(-1);
            const firstValue = chart.data.datasets[0].data[0];
            const lineColor = Number.isFinite(lastValue) && lastValue >= firstValue
                ? colors.positive
                : colors.negative;
            chart.data.datasets[0].borderColor = lineColor;
            chart.data.datasets[0].backgroundColor = lineColor;
            chart.update('none');
        });
    });

    selectedKeys.forEach(key => {
        const stockInfo = stockSymbols[key];
        if (!stockInfo) return;

        const chartWrapper = document.createElement('div');
        const title = document.createElement('h3');
        title.textContent = stockInfo.name;
        title.className = 'market-chart-title';

        const status = document.createElement('p');
        status.className = 'market-chart-status';
        status.setAttribute('role', 'status');
        status.textContent = 'Loading historical market data…';

        const canvas = document.createElement('canvas');
        canvas.id = `marketChart-${key}`;
        canvas.setAttribute('aria-label', `${stockInfo.name} monthly closing prices`);

        chartWrapper.appendChild(title);
        chartWrapper.appendChild(status);
        chartWrapper.appendChild(canvas);
        stockDataContainer.appendChild(chartWrapper);
        chartStatuses[key] = status;

        const ctx = canvas.getContext('2d');
        const colors = getChartColors();

        chartInstances[key] = new Chart(ctx, {
            type: 'line',
            data: {
                labels: [],
                datasets: [{
                    label: 'Monthly Adjusted Close',
                    data: [],
                    fill: false,
                    borderColor: colors.positive,
                    backgroundColor: colors.positive,
                    pointRadius: 3,
                    pointHoverRadius: 6,
                    tension: 0.2
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: true,
                plugins: {
                    legend: {
                        labels: {
                            color: colors.text
                        }
                    },
                },
                scales: {
                    x: {
                        ticks: { color: colors.text },
                        grid: {
                            color: colors.grid
                        }
                    },
                    y: {
                        beginAtZero: false,
                        ticks: { color: colors.text },
                        grid: {
                            color: colors.grid
                        }
                    }
                },
                layout: {
                    padding: 8
                }
            }
        });
    });

    async function fetchStockData(symbol) {
        const url = `https://ambition-proxy-server.onrender.com/api/stock?symbol=${symbol}`;
        try {
            const response = await fetch(url);
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status} for ${symbol}`);
            }
            const data = await response.json();
            const alphaVantageSeries = data["Monthly Adjusted Time Series"] || data["Monthly Time Series"];
            if (alphaVantageSeries && typeof alphaVantageSeries === 'object') {
                const entries = Object.entries(alphaVantageSeries).reverse();
                const dates = entries.map(([date]) => date);
                const closingPrices = entries.map(([, values]) =>
                    Number(values["5. adjusted close"] ?? values["4. close"] ?? values.close)
                );
                if (!closingPrices.length || closingPrices.some((price) => !Number.isFinite(price))) {
                    return { error: 'The stock service returned incomplete monthly prices.' };
                }
                return { dates, closingPrices };
            } else if (data && data.status === "ok" && Array.isArray(data.values)) {
                const reversed = data.values.slice().reverse(); // oldest to newest
                const dates = reversed.map(entry => entry.datetime);
                const closingPrices = reversed.map(entry => parseFloat(entry.close));
                if (!closingPrices.length || closingPrices.some((price) => !Number.isFinite(price))) {
                    return { error: 'The stock service returned incomplete monthly prices.' };
                }
                return { dates, closingPrices };
            } else if (data.Note || data.Information || data["Error Message"] || data.code || data.message) {
                return { error: data.Note || data.Information || data["Error Message"] || data.message || "The stock provider returned an error." };
            } else {
                return { error: 'Unexpected API response format.' };
            }
        } catch (error) {
            console.error(`Error fetching data for ${symbol}:`, error);
            return { error: error.message };
        }
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    async function updateAllStocks() {
        console.log("Fetching stock data...");
        for (let i = 0; i < selectedKeys.length; i++) {
            const key = selectedKeys[i];
            const stockInfo = stockSymbols[key];
            if (!stockInfo) continue;

            console.log(`Fetching historical data for ${stockInfo.name} (${stockInfo.symbol})...`);
            const data = await fetchStockData(stockInfo.symbol);

            if (data && !data.error) {
                const { dates, closingPrices } = data;

                const colors = getChartColors();
                const overallColor = closingPrices[closingPrices.length - 1] >= closingPrices[0] ? colors.positive : colors.negative;

                const chart = chartInstances[key];
                if (chart) {
                    chart.data.labels = dates;
                    chart.data.datasets[0].data = closingPrices;
                    chart.data.datasets[0].borderColor = overallColor;
                    chart.data.datasets[0].backgroundColor = overallColor;
                    chart.update();
                }
                chartStatuses[key].textContent = `Adjusted monthly prices through ${dates[dates.length - 1]}.`;
            } else if (data && data.error) {
                chartStatuses[key].textContent = `Market data unavailable: ${data.error}`;
                console.warn(`Error fetching historical data for ${stockInfo.name}: ${data.error}`);
            } else {
                chartStatuses[key].textContent = 'No market data was returned.';
                console.warn(`No data returned for ${stockInfo.name}`);
            }

            if (i < selectedKeys.length - 1) {
                await sleep(15000);
            }
        }
        const cacheData = {};
        selectedKeys.forEach(key => {
            const chart = chartInstances[key];
            if (chart && chart.data.labels.length) {
                cacheData[key] = {
                    dates: chart.data.labels,
                    closingPrices: chart.data.datasets[0].data
                };
            }
        });
        sessionStorage.setItem('etfChartData', JSON.stringify({
            timestamp: Date.now(),
            data: cacheData
        }));
    }

    const cache = sessionStorage.getItem('etfChartData');
    if (cache) {
        try {
            const parsed = JSON.parse(cache);
            const validCache = parsed?.data &&
                selectedKeys.every((key) => {
                    const series = parsed.data[key];
                    return Array.isArray(series?.dates) && series.dates.length > 0 &&
                        Array.isArray(series.closingPrices) && series.closingPrices.length === series.dates.length &&
                        series.closingPrices.every(Number.isFinite);
                });
            const maxAge = 10 * 60 * 1000;
            if (validCache && Date.now() - parsed.timestamp < maxAge) {
                console.log("Loading ETF data from session cache...");
                Object.entries(parsed.data).forEach(([key, { dates, closingPrices }]) => {
                    const colors = getChartColors();
                    const overallColor = closingPrices[closingPrices.length - 1] >= closingPrices[0] ? colors.positive : colors.negative;
                    const chart = chartInstances[key];
                    if (chart) {
                        chart.data.labels = dates;
                        chart.data.datasets[0].data = closingPrices;
                        chart.data.datasets[0].borderColor = overallColor;
                        chart.data.datasets[0].backgroundColor = overallColor;
                        chart.update();
                    }
                    chartStatuses[key].textContent = `Showing adjusted monthly prices through ${dates[dates.length - 1]}.`;
                });
                setInterval(updateAllStocks, 5 * 60 * 1000);
                return;
            }
        } catch (error) {
            console.warn('Ignoring unreadable market-data cache:', error);
            sessionStorage.removeItem('etfChartData');
        }
    }
    updateAllStocks();
    setInterval(updateAllStocks, 5 * 60 * 1000);
});