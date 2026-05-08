# ISS + News + Restricted AI Dashboard

A Vite + React dashboard that includes:

- Live ISS tracking (15s auto refresh + manual refresh)
- ISS speed calculation using Haversine formula
- ISS trajectory (last 15 positions) on Leaflet map
- People currently in space
- News dashboard (2 categories x 5 articles = 10 total)
- Search, sort, per-category distribution chart, caching (15 minutes)
- AI chatbot powered by Hugging Face model with context restricted to dashboard data
- Dark/light mode toggle with persistence
- Responsive UI, loading states, retry handling, toast notifications

## Tech Stack

- React + Vite
- Leaflet + React Leaflet
- Chart.js + react-chartjs-2
- react-hot-toast

## Environment Variables

Create a `.env` file in project root:

```bash
VITE_NEWS_API_KEY=your_newsapi_key_here
VITE_AI_TOKEN=your_huggingface_token_here
```

Never commit real API keys.

## Run Locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
npm run preview
```

## Deployment (Vercel)

```bash
npm i -g vercel
vercel login
vercel
vercel --prod
```

Add environment variables in Vercel project settings:

- `VITE_NEWS_API_KEY`
- `VITE_AI_TOKEN`
