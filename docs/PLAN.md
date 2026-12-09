# Poly Lens Web App Implementation Plan

## Goal

Build a local-first Lens management app with a dashboard and six use-case areas: Device Controls, Device Software, Near Real-Time Monitoring, Device & Room Insights, Inventory Reporting & Management, and Platform Management.

The MVP has no application sign-in. Lens API credentials and the target tenant ID are configured in the project-root `.env` file. All six areas provide practical, documented read workflows; write workflows are exposed where supported and protected by clear confirmation. This plan covers the MVP, not every field and operation in the Lens GraphQL schema.

## Recommended Architecture

- **Frontend:** Next.js, built as a static site.
- **Backend:** FastAPI serves the static site at `/` and proxies Lens API calls. Load `LENS_CLIENT_ID`, `LENS_CLIENT_SECRET`, `LENS_TENANT_ID`, and `OPENROUTER_API_KEY` from the project-root `.env` file. Keep credentials and OAuth tokens on the backend; do not send them to the browser or include `.env` in the container image.
- **Lens connection:** Exchange the Lens `client_id` and `client_secret` for a bearer token, renew it as required, then call the GraphQL endpoint. Handle GraphQL `errors` in the response body even when the HTTP response is successful.
- **Live monitoring:** The backend owns the authenticated Lens WebSocket connection and relays subscription updates to the UI.
- **Deployment:** One Docker container for the app. Use `uv` for Python dependencies and provide start/stop scripts for macOS, Windows, and Linux.
- **Persistence:** Do not add a database to the MVP unless settings or history must survive restarts. If persistence is approved, use a local SQLite file and create it on startup; SQLite is embedded/file-backed, not a separate database server container. Keep secrets in the ignored `.env` file, not in the database.
- **AI:** Add an AI chat capability in a later phase, using a Cerebras model through OpenRouter. Keep the OpenRouter key server-side, select the exact model when implementing chat, and send only the minimum non-secret data needed.

## Product Structure

- Read Lens Client ID and Client Secret from `.env`; show configuration status and provide an explicit connection test without exposing secret values in the UI.
- After connection, validate the configured `LENS_TENANT_ID`, resolve its region, and open the dashboard for that tenant.
- Dashboard shows only metrics available to the configured tenant, such as device count, connection status, software versions, and selected device/room insight summaries. Avoid presenting unavailable data as zero.
- Left navigation contains the six use cases. Each area provides focused search/filter inputs, results, loading/error states, and operation-specific actions.
- Use the requested palette: blue `#0ea5e9`, purple `#7c3aed`, dark navy `#0f172a`, and gray `#64748b`.

## Use-Case Scope

1. **Device Controls:** Find devices; show call/log information where supported; offer documented device actions such as reboot and metadata updates. Confirm disruptive actions and clearly disclose that rebooting ends active calls; factory reset and bulk destructive actions require explicit approval before inclusion.
2. **Device Software:** Show current device software version/build and product ID from inventory; expose the documented operating-system update mutation with device context and confirmation.
3. **Near Real-Time Monitoring:** Subscribe to device status updates and, where supported, room people-count updates. Make subscription/premium requirements visible and provide connection state and stop controls. Use one subscription for multiple selected devices where applicable.
4. **Device & Room Insights:** Query documented utilization and meeting/room insight data by tenant, location scope, topic, and time range. Respect the API's required combinations and feature availability.
5. **Inventory Reporting & Management:** Search/filter/sort devices, view details, and paginate through results. Use `deviceSearch` rather than deprecated `devices` or `searchDevices`; enforce the documented maximum page size of 5,000.
6. **Platform Management:** Show accessible tenants, tenant/region details, and relevant site/room or member information. Allow tenant creation with explicit confirmation; do not enable destructive administration by default.

## Implementation Phases

1. **Foundation — complete:** Scaffold the Next.js and FastAPI applications, define configuration and health checks, build static frontend assets, serve them from FastAPI at `/`, and add the single-container Docker setup plus platform start/stop scripts. Load secrets from `.env` at runtime without copying them into the image. Backend unit tests, frontend lint/type checks, and the static build pass.
2. **Lens connection — complete:** Read the server-side credentials and tenant ID from environment configuration, implement OAuth token acquisition/refresh, validate tenant access and resolve its region, and consistently report HTTP, OAuth, and GraphQL errors. Eight backend unit tests pass.
3. **Dashboard and inventory — complete:** Implement the app shell, navigation, dashboard, tenant context, inventory search/details, filters, sorting, and pagination. Ten backend tests and two frontend unit tests pass; frontend lint, type checks, and static build pass.
4. **Six use-case areas — complete:** Device Controls, Device Software, and Platform Management have documented inventory, reboot, device-name, OS-update, accessible-tenant, and tenant-creation workflows. Impactful operations require explicit confirmation. Fourteen backend and five frontend unit tests pass; frontend lint, type checks, and static build pass.
5. **Live monitoring and insights — complete:** Add authenticated device-status and people-count subscription relays with start/stop controls, plus device/room chart insights with documented topics and aligned time ranges. Nineteen backend and eight frontend unit tests pass.
6. **Finish and verify — complete except Docker execution:** Complete responsive styling and local setup documentation. Backend/frontend tests, frontend lint and type checks, the production build, and the FastAPI static-site smoke test pass. Docker image/Compose execution remains unverified because Docker is unavailable in the environment.

## API Constraints to Preserve

- Lens credentials are `client_id` and `client_secret`; they are not the user's SSO credentials. The API requires a bearer token, documented as valid for 24 hours.
- The documented endpoints are `https://login.lens.poly.com/oauth/token`, `https://api.silica-prod01.io.lens.poly.com/graphql`, and `wss://api.silica-prod01.io.lens.poly.com/graphql`.
- Begin tenant/device requests from the tenant context and use its `region`. Device inventory resolves within that tenant's region; do not assume one cross-region device query will return complete results.
- Inventory queries can be large: request only needed fields, use pagination, and monitor query-cost/rate-limit response data. The documented per-query cost limit is 10,000 points, with a 100,000-point rolling balance over 60 seconds.
- `peopleCountStream` requires an eligible Lens subscription and supported device/room setup. Make unavailable capabilities explicit rather than silently failing.
- Mutations may have irreversible or service-impacting effects. Surface API errors and operation results; do not treat an HTTP 200 response as proof that a GraphQL operation succeeded.

## Validation

- **Backend tests:** OAuth request/token refresh, GraphQL response errors, pagination and query variable construction, regional tenant context, subscription lifecycle, and write-operation outcomes.
- **Frontend tests:** connection and configured-tenant status, loading/empty/error states, pagination, confirmation before impactful mutations, and live-update start/stop behavior.
- **End-to-end smoke checks:** build and run the Docker container; confirm the UI is served at `/`; connect with authorized Lens credentials and configured tenant ID; load tenant and inventory data; exercise a representative read and approved write in each applicable area; verify live updates where the tenant supports them.
- Do not require production Lens credentials in automated tests; use mocked Lens responses and keep any manual live checks opt-in.

## Decisions for Review

1. **API breadth:** Proposed: implement focused, documented workflows across all six use cases rather than a generic GraphQL console or every schema operation. Confirm whether broader API coverage is required for the MVP.
2. **AI behavior:** Add AI chat in a later phase using a Cerebras model through OpenRouter. Keep OpenRouter calls out of the MVP until chat behavior and data-sharing boundaries are defined.
3. **Persistence and access:** Proposed: keep the target tenant ID in `.env`, make the service local-only, and add SQLite only if non-secret settings/history must persist. Confirm whether preferences need to survive restarts or the app must be accessible beyond the local machine.

## Lens API References Reviewed

- [Getting Started](https://api.lens.poly.com/docs/graphql/getting-started)
- [Regional Availability](https://api.lens.poly.com/docs/graphql/regional-availability)
- [Device Controls](https://api.lens.poly.com/docs/graphql/Use%20Cases%20%26%20Supported%20APIs/device-controls) and [example queries](https://api.lens.poly.com/docs/graphql/Example%20Queries/device-controls-queries)
- [Device Software](https://api.lens.poly.com/docs/graphql/Use%20Cases%20%26%20Supported%20APIs/device-software)
- [Near Real-Time Monitoring](https://api.lens.poly.com/docs/graphql/Use%20Cases%20%26%20Supported%20APIs/near-realtime-monitoring), [device status](https://api.lens.poly.com/docs/graphql/Example%20Queries/near-real-time-device-status), and [people count](https://api.lens.poly.com/docs/graphql/Example%20Queries/near-real-time-people-count)
- [Device & Room Insights](https://api.lens.poly.com/docs/graphql/Use%20Cases%20%26%20Supported%20APIs/device-room-insights) and [example queries](https://api.lens.poly.com/docs/graphql/Example%20Queries/device-room-insights)
- [Inventory Reporting & Management](https://api.lens.poly.com/docs/graphql/Use%20Cases%20%26%20Supported%20APIs/inventory-reporting) and [example queries](https://api.lens.poly.com/docs/graphql/Example%20Queries/inventory-reporting)
- [Platform Management](https://api.lens.poly.com/docs/graphql/Use%20Cases%20%26%20Supported%20APIs/platform-management) and [example queries](https://api.lens.poly.com/docs/graphql/Example%20Queries/platform-management-queries)
