# Postmark Operating Guide

## 1. Local Launch (Single-Process SQL.js)
```bash
npm ci
npm run check
npm run build
npm test
npm start
```
Open `http://127.0.0.1:3000/` in three separate browser profiles (`clerk` / `clerk-local`, `inspector` / `inspector-local`, `judge` / `judge-local`).

## 2. Laboratory CLI & Independent Checker
```bash
node scripts/ruling.cjs data/quay.json summary
node scripts/ruling.cjs data/quay.json plan
node scripts/ruling.cjs data/mirror.json summary
node scripts/generate_evidence.cjs
node scripts/checker.cjs data/quay.json <claim.json>
```

## 3. Network Deployment (Docker Compose + PostgreSQL + Redis + NGINX + Prometheus + Grafana)
```bash
node scripts/setup.cjs
docker build -t postmark:local .
docker compose up --no-build -d --wait
docker compose ps
```
- Public entry point: `http://127.0.0.1:8080/`
- Prometheus: `http://127.0.0.1:9090/`
- Grafana: `http://127.0.0.1:3100/`
- Database migrations for existing installations: `ops/migrations/001_initial_and_upgrade.sql`

## 4. Part D Live Appeal Workflow
1. Open the `/appeal` route in the Postmark console.
2. Enter the old input, new input, predicted conclusion, and reasoning, then click **Lock Immutable Prediction** before running the changed charter.
3. Run the changed charter in `/editor` and `/laboratory`, compare with the prediction, and click **Export JSON** to download the Appeal Bundle (credentials excluded).
