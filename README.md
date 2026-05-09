# JackGPT Market Desk

Recruiter-facing finance intelligence terminal. The app combines public market-data lookups, a React dashboard, FastAPI endpoints, local-model summarization hooks, and graceful fallbacks when dependencies are unavailable.

## Stack

- Frontend: React/Vite
- Backend: FastAPI
- Containerized with a single Dockerfile
- Optional local Ollama-compatible model endpoint
- Optional private metasearch endpoint for current context

## Features

- Ticker search with loading, empty, and error states
- Market snapshot, valuation fields, filings, news, chart data, and risk badges
- Grounded research brief with deterministic fallback
- Stock-aware chat that can use page context and optional web context
- `/health` endpoint reporting dependency status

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
- Generated research is for demo purposes only and is not financial advice.

