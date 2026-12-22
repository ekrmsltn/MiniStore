# Cloud Deployment

This guide covers deploying MiniStore as a cloud web service using either the
Node.js/npm runtime or the repository's Docker image. The setting names vary
between hosting providers; use the equivalent fields on your platform.

## Before deploying

Complete the initial setup in the [operations guide](./operations.md):

- Create the Telegram bot and private Storage Channel. Add the bot as an
  administrator with permission to post there, or make it the channel creator.
- Generate and configure `TELEGRAM_USER_SESSION` for the owner MTProto
  account. The account must be able to read the Storage Channel and delete its
  messages for permanent deletion; MiniStore uses it as a fallback when Bot
  API message deletion fails.
- Configure PostgreSQL using `DATABASE_URL` or the discrete
  `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, and
  `DATABASE_PASSWORD` settings. Supabase and other PostgreSQL hosts are
  supported. Set `DATABASE_SSL=true` when the provider requires TLS.
- Configure a working AI provider.
- Set the environment variables listed below in the platform's protected
  environment/secrets settings. Do not commit credentials or add `.env` to the
  image.

MiniStore persists metadata in PostgreSQL and original media in the Telegram
Storage Channel, not on the service's local filesystem. A persistent disk is
not needed for application data. The service does need outbound HTTPS access
to Telegram, PostgreSQL, and the configured AI provider.

## Import existing Management Channel data

For an existing channel-backed MiniStore installation, stop the old bot before
importing so the Management Channel remains unchanged during the migration.
Configure the PostgreSQL settings and import-only `MANAGEMENT_CHANNEL_ID`, then
follow [the one-time import procedure](./operations.md#one-time-management-channel-import)
before starting the database-backed runtime. Confirm that the importer reports
the expected entity counts. Do not copy the Management Channel setting into
the running service environment.

## Choose a runtime

Use one of these configurations for a web service connected to the repository
and `main` branch (or the branch you deploy from). Keep the repository root as
the build context unless your provider uses separate source-directory and
Docker-context settings.

### Node.js with npm

Set the platform fields to:

| Field             | Value                        |
| ----------------- | ---------------------------- |
| Repository branch | `main` or your deploy branch |
| Runtime           | Node.js                      |
| Root directory    | `bot`                        |
| Build command     | `npm ci && npm run build`    |
| Start command     | `npm start`                  |
| Health check path | `/health`                    |

Use Node.js 22.12 or newer. The build compiles TypeScript, and `npm start`
runs the compiled `dist/main.js`.

### Docker

Set the platform fields to:

| Field                           | Value                        |
| ------------------------------- | ---------------------------- |
| Repository branch               | `main` or your deploy branch |
| Runtime                         | Docker                       |
| Root directory / Docker context | Repository root              |
| Dockerfile path                 | `docker/Dockerfile`          |
| Build command                   | Clear or leave unset         |
| Start command / Docker command  | Clear or leave unset         |
| Health check path               | `/health`                    |

The Dockerfile installs dependencies, builds the TypeScript application, and
starts it with its default command. Do not override that command unless you
intend to replace the image's `CMD`.

The Docker image starts the compiled app directly with the platform-provided
environment; it does not load the repository-root `.env` or use the local
`dotenv-cli` preload. The Render blueprint uses this Docker runtime, so set
`NODE_EXTRA_CA_CERTS` to the mounted Secret File path in Render's environment.

## Deploy on Render

1. Push the version you want to deploy to GitHub. In Render, create or open the
   MiniStore service and select the repository and branch to deploy. For a new
   service, create it from the repository's Blueprint so Render reads
   `render.yaml`.
2. Confirm the service settings match the Blueprint:

   | Render setting                 | Value               |
   | ------------------------------ | ------------------- |
   | Root Directory                 | Leave blank         |
   | Runtime                        | Docker              |
   | Dockerfile Path                | `docker/Dockerfile` |
   | Docker Build Context Directory | `.`                 |
   | Docker Command                 | Leave blank         |
   | Health Check Path              | `/health`           |
   | Auto-Deploy                    | `On Commit`         |

   Keep the service as a web service and run one instance. Leave build/start
   command overrides empty so the Dockerfile controls how the image is built
   and started. Use `After CI Checks Pass` for Auto-Deploy only if checks are
   configured in the connected repository and should gate deployment.

3. In the service's Environment settings, provide the required values from the
   [environment-variable table](#configure-environment-variables). Keep
   `DATABASE_SSL=true`. If Supabase needs a CA certificate, add it as a Render
   Secret File and set `NODE_EXTRA_CA_CERTS` to its mounted path, for example
   `/etc/secrets/prod-ca-2021.crt`; do not paste the certificate contents into
   that variable.
4. Leave `WEBHOOK_URL` unset unless you need to override the public URL. On
   Render, MiniStore derives it from `RENDER_EXTERNAL_URL`; `WEBHOOK_SECRET`
   must still be configured. Do not run another service with the same bot
   token, because registering its webhook would replace this service's webhook.
5. Deploy the service and wait for it to become healthy. Check the deploy logs
   for successful PostgreSQL access, index initialization, and webhook
   registration. Open the service's `/health` URL and confirm it returns `200`,
   then send a test message to the bot. If health remains `503`, use the
   startup error immediately before it in the logs to identify the failing
   dependency.

## Configure environment variables

Set these in the provider's runtime environment settings for either runtime.
For the one-time import, also set `MANAGEMENT_CHANNEL_ID`; the owner session
must be able to read it. The importer is read-only and the running bot does not
need this variable afterward.

| Variable                | Required value                                                            |
| ----------------------- | ------------------------------------------------------------------------- |
| `BOT_TOKEN`             | Telegram Bot API token                                                    |
| `API_ID`                | Telegram API application ID                                               |
| `API_HASH`              | Telegram API application hash                                             |
| `TELEGRAM_USER_SESSION` | Authenticated owner MTProto session                                       |
| `STORAGE_CHANNEL_ID`    | Private Storage Channel ID in `-100...` format                            |
| `DATABASE_URL`          | PostgreSQL connection URL (alternative to discrete settings)              |
| `DATABASE_HOST`         | PostgreSQL server host (alternative to `DATABASE_URL`)                    |
| `DATABASE_PORT`         | Optional PostgreSQL port; defaults to `5433` when using discrete settings |
| `DATABASE_NAME`         | PostgreSQL database name                                                  |
| `DATABASE_USER`         | PostgreSQL login user                                                     |
| `DATABASE_PASSWORD`     | PostgreSQL login password                                                 |
| `DATABASE_SSL`          | `true` when the database requires TLS                                     |
| `NODE_EXTRA_CA_CERTS`   | Mounted CA file path when Node.js does not already trust the database CA  |
| `OWNER_ID`              | Owner's numeric Telegram ID                                               |
| `WEBHOOK_URL`           | Public HTTPS URL ending in `/telegram/webhook`                            |
| `WEBHOOK_SECRET`        | Random 32–256 character webhook secret                                    |
| `AI_BASE_URL`           | HTTPS base URL for the AI provider                                        |
| `API_KEY`               | AI provider key                                                           |
| `AI_MODEL`              | Model identifier accepted by the provider                                 |
| `NODE_ENV`              | `production`                                                              |

`AI_API_FORMAT` is optional and defaults to `openai-compatible`; set it to
`anthropic` for the provider's Anthropic Messages API. `LOG_LEVEL` is also
optional and defaults to `info`.

If PostgreSQL requires a CA certificate that Node.js does not already trust,
upload the certificate as a secret file in the hosting platform and set
`NODE_EXTRA_CA_CERTS` to its mounted file path. On Render, a secret file named
`prod-ca-2021.crt` is mounted at `/etc/secrets/prod-ca-2021.crt`, so set the
variable to that path. The variable contains a path, not the certificate text;
Node.js reads it when the process starts. Keep `DATABASE_SSL=true` enabled so
the server certificate is still validated.
For `SELF_SIGNED_CERT_IN_CHAIN` and other TLS startup failures, follow the
[PostgreSQL TLS troubleshooting steps](./operations.md#troubleshooting) as well;
they explain how to verify the file and test a strict-TLS database connection.

Set `WEBHOOK_URL` to the service's stable, public HTTPS address plus
`/telegram/webhook`. Do not use a private/internal service address or a
temporary preview URL. If the public service URL changes, update
`WEBHOOK_URL` and restart or redeploy so MiniStore registers the new address
with Telegram. Generate a secret with `openssl rand -hex 32`; keep it private.
For Render web services, MiniStore derives the URL from Render's
`RENDER_EXTERNAL_URL` when `WEBHOOK_URL` is not set; the webhook secret must
still be configured. For other providers, set `WEBHOOK_URL` explicitly.

Do not set a fixed `PORT` unless your provider explicitly requires it. Web
service platforms commonly assign `PORT` at runtime; MiniStore listens on that
value and defaults to `3000` for local use. The service must be publicly
reachable over HTTPS at `WEBHOOK_URL`, and any proxy must forward
`/telegram/webhook` and preserve Telegram's
`X-Telegram-Bot-Api-Secret-Token` header.

## Health and startup

Configure the platform health check to use `GET /health`. It returns `200`
after Telegram credentials and Storage Channel access have been checked, the
PostgreSQL schema and index are ready, and webhook registration
succeeds. It returns `503` while startup is still retrying dependencies; allow
sufficient startup time in the provider's health-check settings. Check the
service logs if it does not become healthy.

After deployment, confirm that `/health` returns `200`, the logs show database
initialization, webhook registration, and index recovery succeeded, and the
bot responds in Telegram.
The bot remains in webhook mode; do not configure a polling worker.

## Switch an existing service to Docker

When migrating a live Node/npm service:

1. Commit and push the Dockerfile and deployment configuration to the branch
   the cloud service deploys.
2. Record the current environment values securely. Keep the same bot token,
   owner session, channel IDs, owner ID, AI settings, and webhook secret. Use
   the new service's stable public URL in `WEBHOOK_URL` if it differs.
3. Change the existing service to the Docker runtime if the provider supports
   it. Set the Dockerfile path to `docker/Dockerfile`, use the repository root
   as context, and clear the Node build and start commands. Keep the health
   check at `/health`.
4. If the provider cannot change an existing service's runtime, create a
   replacement service with those settings and copy the protected environment
   values. Do not create a second independently running bot.
5. Stop the old service before starting the Docker service with the same bot
   token. Telegram allows one webhook per bot; two services can replace each
   other's webhook and interrupt updates.
6. Wait for healthy status, inspect startup logs, and test the bot in Telegram.
   The index is reconstructed from PostgreSQL when the new container starts.

Run exactly one instance. Multiple replicas have separate in-memory indexes
and can conflict while processing updates or registering the webhook.
