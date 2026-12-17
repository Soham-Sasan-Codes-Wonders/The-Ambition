# The Ambition

My personal portfolio site. It's plain HTML, CSS, and JavaScript with no build step: pages are in `html-section/`, styles in `css-section/`, and scripts in `js/`. `index.html` redirects to `html-section/main.html`. Every page has a light and dark theme.

The data for 10-K, Decoded is built by the Python pipeline in `tools/annual-report-decoder/`, which has its own README. The rest of this file covers the parts that need a server: the portfolio assistant, the weather map, and the market chart.

## Running the portfolio assistant on my computer

The assistant sends a visitor's question from the browser to the portfolio API on Render. Render forwards it through an authenticated Cloudflare Tunnel to LM Studio on a separate computer of mine, then returns the answer. The visitor does not need LM Studio. The model computer must be online, the model loaded, LM Studio serving, and the tunnel running.

**Do not expose LM Studio's port 1234 to the internet, enable LAN access, or configure router port forwarding.** The Access service token belongs only in Render's environment settings, never in the browser or a committed file.

### A. Start the model on the computer that will host it

1. In LM Studio, load the model you want the portfolio to use.
2. Open **Developer** / **Local Server**, set the port to **1234**, and start the OpenAI-compatible server.
3. Keep the server listening on `127.0.0.1` / `localhost`; leave network or LAN access disabled.
4. On that same computer, confirm the model list responds:

   ```sh
   curl http://127.0.0.1:1234/v1/models
   ```

   Keep this computer awake and connected while you want the public assistant available. CORS in LM Studio is not needed: the browser talks to Render, and Render talks to the tunnel.

### B. Give the host computer a private, stable tunnel address

You need a domain whose DNS is managed by Cloudflare. Replace `example.com` and the username/UUID below with your own values; `llm.example.com` is just an example.

On macOS, install the Cloudflare tunnel client and create a named tunnel:

```sh
brew install cloudflared
cloudflared tunnel login
cloudflared tunnel create portfolio-llm
cloudflared tunnel route dns portfolio-llm llm.example.com
```

`tunnel create` prints a tunnel UUID and creates a credentials JSON file in `~/.cloudflared/`. Create `~/.cloudflared/config.yml` using those actual values:

```yaml
tunnel: YOUR-TUNNEL-UUID
credentials-file: /Users/YOUR-MAC-USERNAME/.cloudflared/YOUR-TUNNEL-UUID.json
ingress:
  - hostname: llm.example.com
    service: http://127.0.0.1:1234
  - service: http_status:404
```

Start the tunnel in a Terminal window on the model computer:

```sh
cloudflared tunnel run portfolio-llm
```

Keep that command running. On Windows or Linux, install `cloudflared` from Cloudflare's official download instructions, then use the same named-tunnel, DNS-route, YAML-ingress, and `cloudflared tunnel run portfolio-llm` steps. Keep the credentials JSON private.

### C. Require Cloudflare Access service authentication

In the Cloudflare dashboard:

1. Open **Zero Trust → Access → Applications** and add a **Self-hosted** application for the exact hostname `llm.example.com`.
2. Add a policy whose action is **Service Auth**, and include a service token. Do not add a public `Everyone` allow policy.
3. Open **Access → Service Auth → Service Tokens**, create a token for the Render portfolio API, and copy its Client ID and Client Secret once. These values are secrets.

The tunnel is outbound from your computer and keeps LM Studio bound to localhost. Render connects to the Cloudflare hostname with the service-token headers; the public browser never receives the token.

### D. Configure and redeploy the existing portfolio API on Render

In the Render dashboard, open the existing `ambition-proxy-server` service, confirm its **Root Directory** is `proxy-server`, and set the following under **Environment**. Use **Save and deploy** after entering them:

| Variable | Value |
|---|---|
| `PORTFOLIO_ALLOWED_ORIGINS` | `https://soham-sasan-codes-wonders.github.io` for the standard GitHub Pages host, or the exact origin of your custom domain. No path or trailing slash. |
| `LM_STUDIO_BASE_URL` | `https://llm.example.com/v1` using your real tunnel hostname. |
| `CF_ACCESS_CLIENT_ID` | The Cloudflare Access service-token Client ID. |
| `CF_ACCESS_CLIENT_SECRET` | The matching Client Secret. |

If GitHub Pages or your custom domain is different, copy the site origin from the browser address bar: it is the `https://host` part only, not `/The-Ambition/` or another path. The service uses Render's existing API hostname, `https://ambition-proxy-server.onrender.com`.

### E. Verify the round trip

1. Check that the Render deployment completed successfully.
2. On the model computer, leave LM Studio serving and `cloudflared tunnel run portfolio-llm` running.
3. Open the public portfolio, open the Lab, scroll to **Ask about my work**, and choose **Connect to my model**.
4. Wait for the loaded model to appear, ask a short question, and confirm the reply appears.

For quick responses, keep the model loaded, choose a quantized model that your computer can run comfortably, and avoid competing GPU/CPU workloads. The assistant asks the model for a short response and caps generation at 220 tokens; network latency, model size, host speed, Render cold starts, and computer sleep still affect response time. A sleeping/free-tier API service cannot guarantee fast first responses. The assistant does not save conversations; do not enter sensitive information.

## Weather map and market snapshots

The map uses CARTO basemap tiles, so it does not depend on OpenStreetMap's volunteer tile servers. Temperature and cloud layers use the existing Render proxy and OpenWeatherMap. Set `OPENWEATHERMAP_API_KEY` in the Render API service environment to your OpenWeatherMap key; the older `OPENWEATHERMAP_KEY` name remains supported. The key must be active for the OpenWeatherMap map-tile API. Keep it on the server, not in portfolio JavaScript.

The market snapshot uses the existing Alpha Vantage proxy. Its Render service needs `ALPHAVANTAGE_KEY`. Both keys are configured in Render's Environment settings, not in source files.

## Writing a take on a 10-K, Decoded company

10-K, Decoded shows the generated brief first. If I've written about a company, a short "My take" block appears under the brief and links to the post. Nothing shows for companies I haven't written about.

1. Copy `html-section/blog/_template.html` to `html-section/blog/YYYY-MM-ticker-10k.html` (for example `2027-01-jpm-10k.html`) and replace every `TODO`.
2. Add the post to the list in `html-section/blog.html`, newest first, and delete the "No posts yet." line. The commented example in that file shows the markup.
3. Add an entry for the ticker in `data/decoded/takes.js`:

   ```js
   window.DECODED_TAKES = {
       "JPM": { url: "blog/2027-01-jpm-10k.html", title: "What stood out in JPMorgan's 10-K", date: "2027-01-15" }
   };
   ```

   `url` is relative to `html-section/`. Only `https://` links and plain relative paths are accepted.

The Writing page isn't in the site nav yet. Add it to `js/site-nav.js` once there's a first post.
