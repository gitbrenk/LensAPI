The Poly Lens API web app

Business Requirements
This project is building a Lens Management WebApp using the Lens APIs.
The Lens API documentation is available at https://api.lens.poly.com/
Please study the Lens API documentation in its entirety to understand how to use it
The WebApp will have a dashboard to shows the most important telemetry available for the status and performance of the devices in the inventory
The WebApp will allow the user to engage all 6 use cases of the Lens APIs:
  1. Device Controls
  2. Device Software
  3. Near Real-Time Monitoring
  4. Device & Room Insights
  5. Inventory Reporting & Management
  6. Platform Management

Key features:
A user can sign in
When signed in, the user sees the dashboard and a left pane menu for the 6 use cases
Each use case will have its own center pane for leveraging the associated API for query and write access

Limitations
For the MVP, there is no need for user sign-in, but the user will be able to enter the Lens Tenant ID and API Key
If needed, a database will use SQLLite in its own docket container running locally. 

Technical Decisions
NextJS frontend
If Backend is needed, use Python FastAPI backend, including serving the static NextJS site at /
Everything packaged into a Docker container
Use "uv" as the package manager for python in the Docker container
Use OpenRouter for the AI calls. An OPENROUTER_API_KEY is in .env in the project root
Use openai/gpt-oss-120b as the model
Use SQLLite local database for the database, creating a new db if it doesn't exist
Start and Stop server scripts for Mac, PC, Linux in scripts/

Color Scheme
Blue Primary: #0ea5e9 - links, key sections
Purple Secondary: #7c3aed - submit buttons, important actions, accent lines, highlights
Dark Navy: #0f172a - main headings
Gray Text: #64748b - supporting text, labels

Coding standards
Use latest versions of libraries and idiomatic approaches as of today
Keep it simple - NEVER over-engineer, ALWAYS simplify, NO unnecessary defensive programming. No extra features - focus on simplicity.
Be concise. Keep README minimal. IMPORTANT: no emojis ever
When hitting issues, always identify root cause before trying a fix. Do not guess. Prove with evidence, then fix the root cause.
Working documentation
All documents for planning and executing this project will be in the docs/ directory. Please review the docs/PLAN.md document before proceeding.
