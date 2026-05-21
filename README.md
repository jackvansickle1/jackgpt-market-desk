# JackGPT Market Desk

Recruiter-facing finance intelligence terminal. It combines public market-data lookups, SEC/companyfacts enrichment, a React dashboard, FastAPI endpoints, local-model hooks, and graceful fallback logic when free data sources are missing or slow.

## What Recruiters Should Inspect

- `backend/main.py`: no-key market-data fallbacks, SEC statement extraction, filing citations, ticker chat context, rate limiting, and health checks.
- `frontend/src/App.jsx`: dashboard state management, advanced chart rendering, stock-aware chat, news, filings, peers, and source-intelligence panels.
- `frontend/src/App.css`: responsive dark command-center layout without default template styling.

## Stack

- Frontend: React/Vite
- Backend: FastAPI
- Dockerized as a single read-only public service
- Optional local Ollama-compatible model endpoint
- Optional web-search endpoint for current context

## Features

- Ticker search with loading, empty, and error states
- Market snapshot, valuation fields, financial statements, filings, news, chart data, risk badges, and buy/sell signal explanations
- SEC citation trail and no-key comparable-company watchlist
- Deterministic, data-grounded research brief with optional local-model enhancement
- Stock-aware chat that answers company-description questions directly before valuation framing
- `/health` endpoint reporting backend, market feed, AI, and search dependency status

## Development

```bash
cd frontend
npm install
npm run build

cd ../..
docker build -t jackgpt-market-desk .
docker run --rm -p 8010:8010 jackgpt-market-desk
```

## Safety Notes

- No API keys or paid data providers are required.
- This repository excludes runtime logs, host bridge response caches, databases, and local config.
- This is a portfolio research demo, not external analyst consensus.
- Generated research is for demo purposes only and is not financial advice.
