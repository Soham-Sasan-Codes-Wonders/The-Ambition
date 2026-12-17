require('dotenv').config();
const express = require('express');
const axios = require('axios');
const { createDecodedRouter } = require('./decoded');
const app = express();
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  next();
});
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);
app.use(express.static('public'));
app.use(express.json({ limit: '24kb' }));

const portfolioOrigins = new Set(
  (process.env.PORTFOLIO_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);
const assistantRequests = new Map();
const assistantWindowMs = 10 * 60 * 1000;
const assistantRequestLimit = 12;
const portfolioContext = `You are the portfolio guide for Soham Sasan's digital portfolio, "The Ambition".
Answer from the facts below only. If something is not listed, say you do not know and suggest contacting Soham. Answer in 2–4 concise sentences, usually under 100 words. Do not invent accomplishments, employers, skills, numbers, or model performance. Do not give financial or investment advice.

ABOUT SOHAM
- Soham Sasan studies Nanotechnology Engineering (BASc) at the University of Waterloo, expected to graduate in June 2029.
- He is pursuing roles in finance, risk, and analytics. His focus is AI and risk: model development, validation, data quality, and controls, explained clearly to nontechnical stakeholders.
- His interests include finance, politics, history, AI, and meteorology. He enjoys gardening and experimenting with new technology.
- Resumes (a Financial Services version and an AI & Risk version) and contact links are in the "Resume & contact" section of the home page. Email: ssasan@uwaterloo.ca.

EXPERIENCE
- Royal Bank of Canada, Technical Systems Analyst, Group Insurance IT (Sep 2026 to present, Mississauga): supports access management and system configuration reviews for compliance with internal security policies; maintains technical documentation and runbooks for an auditable record of operating procedures; is building an AI chatbot connected to Confluence and Jira APIs.
- MOLwise, Research Intern (Jan to Apr 2026, London, ON): built an AI scoring and ranking pipeline in Python and TensorFlow for PCR and cell-SELEX data, increasing screening throughput by 25% and reducing manual analysis time by 30%; integrated computational analysis into lab workflows, improving data accuracy and reproducibility by 15%.
- Relanto.ai, AI Intern (May to Aug 2025, Toronto): built predictive machine learning models for financial services applications, improving prediction accuracy by 15% through feature engineering and hyperparameter tuning; automated data workflows, reducing manual effort by 40%; piloted generative AI applications and presented their value and limitations.

SKILLS AND CERTIFICATIONS
- Risk and controls: access management, configuration reviews, security policy compliance, process documentation and runbooks, intellectual property fundamentals (WIPO).
- Quantitative and AI: statistical modeling, model evaluation (R squared, RMSE, maximum error), feature engineering, hyperparameter tuning, machine learning, generative AI evaluation, data cleaning.
- Tools: Python (Pandas, NumPy, scikit-learn, TensorFlow, Matplotlib), SQL, MATLAB, Java, JavaScript, Excel, Power BI, Streamlit.
- Certifications: CFA Investment Foundations (candidate), Deloitte Data Analytics Certificate (candidate), WIPO Academy course.

PROJECTS
- 10-K, Decoded (decoded.html): turns the annual reports (10-Ks) of JPMorgan, Bank of America, Wells Fargo, Goldman Sachs, Visa and American Express into a short plain-English read. Figures come straight from the SEC's structured XBRL data, and the AI only writes the explanation; a checker confirms every number in the text matches the filing. It also shows which risk factors are new compared with last year's report, explains jargon using the company's own numbers, offers Plain English and Analyst reading levels, and can compare two companies side by side. A live mode handles other tickers when the AI host is online. It is not investment advice.
- Python Curve-Fitting Application: a Streamlit app using NumPy, Pandas and Matplotlib for 2D and 3D curve fitting from entered values or CSV input.
- Java Tic-Tac-Toe: a two-player GUI project; a browser Tic-Tac-Toe demo is also on the site.
- MATLAB projects include Cartesian-to-polar conversion, matrix transpose with tests, and Cholesky decomposition.
- High-school projects include a Western Mathematics Exposition poster about limits and a research paper proposing an AI-based warning system for ventricular tachycardia. Awards include UCMAS competition placements, a Sir Isaac Newton Physics Contest certificate of distinction, and a Schulich Leader Scholarship nomination.
- The Lab page holds experiments: locally run LLM chatbots, this assistant, browser Tic-Tac-Toe, a face-expression demo, a CAPTCHA demo, a global weather map, and the high school archive. The About page has market charts.

Point visitors to relevant pages by their visible page names.`;

function assistantAccess(req, res, next) {
  if (portfolioOrigins.size === 0) {
    return res.status(503).json({ error: 'The portfolio assistant is not configured.' });
  }

  const origin = req.get('Origin');
  if (!origin || !portfolioOrigins.has(origin)) {
    return res.status(403).json({ error: 'This origin is not allowed to use the portfolio assistant.' });
  }

  res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Max-Age', '600');
  res.set('Vary', 'Origin');
  res.set('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.sendStatus(204);

  const now = Date.now();
  const recentRequests = (assistantRequests.get(req.ip) || [])
    .filter((timestamp) => now - timestamp < assistantWindowMs);
  if (recentRequests.length >= assistantRequestLimit) {
    res.set('Retry-After', String(Math.ceil((assistantWindowMs - (now - recentRequests[0])) / 1000)));
    return res.status(429).json({ error: 'Assistant request limit reached. Please try again later.' });
  }
  recentRequests.push(now);
  assistantRequests.set(req.ip, recentRequests);
  if (assistantRequests.size > 5000) {
    for (const [ip, timestamps] of assistantRequests) {
      if (timestamps.every((timestamp) => now - timestamp >= assistantWindowMs)) assistantRequests.delete(ip);
    }
  }
  next();
}

function getModelHost() {
  const baseUrl = process.env.LM_STUDIO_BASE_URL;
  const clientId = process.env.CF_ACCESS_CLIENT_ID;
  const clientSecret = process.env.CF_ACCESS_CLIENT_SECRET;
  if (!baseUrl || !clientId || !clientSecret) return null;

  const parsedUrl = new URL(baseUrl);
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    throw new Error('LM_STUDIO_BASE_URL must be an HTTPS URL without embedded credentials or query parameters.');
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    headers: {
      'CF-Access-Client-Id': clientId,
      'CF-Access-Client-Secret': clientSecret
    }
  };
}

app.use('/api/portfolio-assistant', assistantAccess);

app.get('/api/portfolio-assistant/models', async (req, res) => {
  try {
    const modelHost = getModelHost();
    if (!modelHost) return res.status(503).json({ error: 'The model host is not configured.' });
    const response = await axios.get(`${modelHost.baseUrl}/models`, {
      headers: modelHost.headers,
      timeout: 20000,
      maxRedirects: 0
    });
    if (response.status < 200 || response.status >= 300) {
      return res.status(502).json({ error: 'The model host could not list available models.' });
    }
    res.status(200).json(response.data);
  } catch (error) {
    console.error('Portfolio model-list request failed:', error.message);
    res.status(502).json({ error: 'The model host is unavailable. Check that the host computer and LM Studio are online.' });
  }
});

app.post('/api/portfolio-assistant/chat/completions', async (req, res) => {
  const { model, messages } = req.body || {};
  if (typeof model !== 'string' || !model.trim() || model.length > 160 ||
      /[\u0000-\u001f]/.test(model) || !Array.isArray(messages) ||
      messages.length < 1 || messages.length > 8) {
    return res.status(400).json({ error: 'Provide a model and up to eight recent user/assistant messages.' });
  }

  const safeMessages = [];
  let totalCharacters = 0;
  for (const message of messages) {
    if (!message || !['user', 'assistant'].includes(message.role) ||
        typeof message.content !== 'string' || !message.content.trim() ||
        message.content.length > 4000) {
      return res.status(400).json({ error: 'Messages must have a user or assistant role and contain at most 4,000 characters.' });
    }
    totalCharacters += message.content.length;
    safeMessages.push({ role: message.role, content: message.content });
  }
  if (safeMessages[safeMessages.length - 1].role !== 'user' || totalCharacters > 10000) {
    return res.status(400).json({ error: 'The latest message must be from the user and the conversation must stay under 10,000 characters.' });
  }

  try {
    const modelHost = getModelHost();
    if (!modelHost) return res.status(503).json({ error: 'The model host is not configured.' });
    const response = await axios.post(`${modelHost.baseUrl}/chat/completions`, {
      model: model.trim(),
      messages: [
        { role: 'system', content: portfolioContext },
        ...safeMessages
      ],
      temperature: 0.3,
      max_tokens: 220,
      stream: false
    }, {
      headers: { ...modelHost.headers, 'Content-Type': 'application/json' },
      timeout: 70000,
      maxRedirects: 0,
      maxBodyLength: 24 * 1024
    });
    res.status(200).json(response.data);
  } catch (error) {
    console.error('Portfolio model completion failed:', error.response?.status || error.message);
    res.status(502).json({ error: 'The model host is unavailable or did not complete the request.' });
  }
});

// 10-K, Decoded live mode (own origin check + rate limit)
app.use('/api/decoded', createDecodedRouter());

app.get('/api/stock', async (req, res) => {
  const { symbol } = req.query;
  const apiKey = process.env.TWELVE_DATA_KEY;
  const allowedSymbols = new Set(['DIA', 'SPY', 'QQQ']);
  if (typeof symbol !== 'string' || !allowedSymbols.has(symbol.toUpperCase())) {
    return res.status(400).json({ error: 'Unsupported market symbol.' });
  }
  if (!apiKey) {
    return res.status(503).json({ error: 'Market data is not configured. Set TWELVE_DATA_KEY on the API host.' });
  }
  try {
    const response = await axios.get(`https://api.twelvedata.com/time_series`, {
      params: {
        symbol: symbol.toUpperCase(),
        interval: '1day',
        outputsize: 100,
        apikey: apiKey
      },
      timeout: 10000
    });
    res.json(response.data);
  } catch (error) {
    console.error('Twelve Data API error:', error.response?.data || error.message);
    res.status(500).json({ error: 'Failed to fetch stock data' });
  }
});

app.get('/api/weather-tile', async (req, res) => {
  const { layer, z, x, y } = req.query;
  const apiKey = process.env.OPENWEATHERMAP_API_KEY || process.env.OPENWEATHERMAP_KEY;
  const allowedLayers = new Set(['temp_new', 'clouds_new']);

  if (!layer || !z || !x || !y) {
    return res.status(400).json({ error: 'Missing tile parameters: layer, z, x, y' });
  }
  if (!allowedLayers.has(layer)) {
    return res.status(400).json({ error: 'Unsupported weather layer.' });
  }
  if (!/^\d+$/.test(z) || !/^\d+$/.test(x) || !/^\d+$/.test(y) ||
      Number(z) > 18 || Number(x) >= 2 ** Number(z) || Number(y) >= 2 ** Number(z)) {
    return res.status(400).json({ error: 'Invalid weather tile coordinates.' });
  }
  if (!apiKey) {
    return res.status(503).json({ error: 'The weather service is not configured. Set OPENWEATHERMAP_API_KEY on the API host.' });
  }

  const tileUrl = `https://tile.openweathermap.org/map/${layer}/${z}/${x}/${y}.png?appid=${apiKey}`;
  try {
    const response = await axios.get(tileUrl, {
      responseType: 'arraybuffer',
      timeout: 10000,
      maxRedirects: 0
    });
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'public, max-age=900');
    res.send(response.data);
  } catch (error) {
    console.error('Weather tile error:', error.response?.status || error.message);
    res.status(error.response?.status === 401 || error.response?.status === 403 ? 502 : 503)
      .json({ error: 'Weather tiles are unavailable. Check the API host weather-key setting and OpenWeatherMap account.' });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});