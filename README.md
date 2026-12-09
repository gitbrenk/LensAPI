# Poly Lens

Local-first Poly Lens management app. Lens credentials and the tenant ID stay in the server-side `.env` file.

## Run locally

1. Copy `.env.example` to `.env` and set `LENS_CLIENT_ID`, `LENS_CLIENT_SECRET`, and `LENS_TENANT_ID`. `OPENROUTER_API_KEY` is optional until AI features are added.
2. Start the Docker Compose app with `scripts/start.ps1` on Windows or `scripts/start.sh` on macOS/Linux.
3. Open [http://localhost:8000](http://localhost:8000). Stop it with the matching `scripts/stop` script.
