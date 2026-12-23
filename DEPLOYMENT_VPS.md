# Deploying the dashboard on a single VPS

This guide sets up one Ubuntu server that runs one instance of the application behind Nginx. No external database is used. Nothing here has been run on a real server yet; go through it once on a fresh server before giving users access.

Replace `reports.example.com`, `ADMIN_IP` and the bracketed values with your own.

## 1. What you need

| Item | Requirement |
|---|---|
| Server | Ubuntu 24.04 LTS, 2 vCPU, 8 GB RAM, 40 GB disk or more |
| Domain | An A record (and AAAA, if IPv6 is used) pointing to the server |
| Off-server backup location | Storage in another account or region |
| Anthropic Console | A monthly spend limit set on the workspace that owns the API key |

**Run one instance only.** The spend ledger, sign-in limits and report data belong to one process. Do not use PM2 cluster mode, several containers or a load balancer.

### Folders

| Path | Contents | Backed up |
|---|---|---|
| `/opt/fortinet-dashboard/releases/<date>` | One folder per deployed version | No |
| `/opt/fortinet-dashboard/current` | Link to the version in use | No |
| `/etc/fortinet-dashboard/app.env` | Settings and secrets | Separately, encrypted |
| `/var/lib/fortinet-dashboard` | Spend ledger, Semrush snapshots, signed-out sessions | Yes |
| `/var/lib/fortinet-dashboard-guard` | Ledger guard file | **No, never** (see section 9) |

## 2. Prepare Ubuntu

```bash
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y nginx ufw fail2ban unattended-upgrades git curl
sudo dpkg-reconfigure -plow unattended-upgrades
sudo timedatectl set-timezone UTC

# Administrator account
sudo adduser deploy && sudo usermod -aG sudo deploy

# The application's own account: no login
sudo useradd --system --home /opt/fortinet-dashboard --shell /usr/sbin/nologin dashboard

sudo install -d -o deploy    -g dashboard -m 750 /opt/fortinet-dashboard /opt/fortinet-dashboard/releases
sudo install -d -o root      -g dashboard -m 750 /etc/fortinet-dashboard
sudo install -d -o dashboard -g dashboard -m 700 /var/lib/fortinet-dashboard /var/lib/fortinet-dashboard-guard
```

Add 2 GB of swap as a safety margin for builds:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 3. SSH and firewall

Copy your public key to the `deploy` account and confirm that you can sign in with it **in a second terminal** before you continue.

`/etc/ssh/sshd_config.d/10-hardening.conf`:

```
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
AllowUsers deploy
```

```bash
sudo sshd -t && sudo systemctl reload ssh
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow from ADMIN_IP to any port 22 proto tcp   # or: sudo ufw limit OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
```

Port 3000 stays closed: the application only listens on `127.0.0.1`.

## 4. Install Node.js

The application was tested with Node.js 22. Its support ends in April 2027, so plan a test with the next LTS version before then.

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x -o nodesource_setup.sh
less nodesource_setup.sh            # review before running
sudo -E bash nodesource_setup.sh && sudo apt install -y nodejs
node --version
```

## 5. Settings

Create `/etc/fortinet-dashboard/app.env` (`root:dashboard`, mode `640`). `.env.example` describes every setting. Required for production:

```
APP_DATA_DIR=/var/lib/fortinet-dashboard
ANTHROPIC_LEDGER_GUARD_PATH=/var/lib/fortinet-dashboard-guard/anthropic-ledger-guard.json
TRUST_PROXY=true

DEMO_SHARED_PASSWORD=[a new long password]
AUTH_SESSION_SECRET=[output of: openssl rand -hex 32]

GSC_SITE_URL=https://www.fortinet.com/
GOOGLE_SERVICE_ACCOUNT_EMAIL=[...]
GOOGLE_PRIVATE_KEY="[one line, with \n between the lines]"

AI_PRIMARY_PROVIDER=anthropic
AI_FALLBACK_ENABLED=false
ANTHROPIC_API_KEY=[...]
ANTHROPIC_MODEL=claude-haiku-5-5
ANTHROPIC_BUDGET_USD=5
ANTHROPIC_TESTING_CAP_USD=0.05
ANTHROPIC_MAX_COST_PER_INTERACTION_USD=0.02
AI_CLIENT_DATA_AUTHORIZED=[true only once the client data approval covers this server]

SEMRUSH_MODE=snapshot
SEMRUSH_LIVE_RETRIEVAL_ENABLED=false
SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED=false
```

- **Remove `ANTHROPIC_BUDGET_LEDGER_PATH`** if you copy settings from a local `.env.local`. Its relative path would put the ledger inside the application folder.
- Use a new password and session secret; do not reuse the local ones.

## 6. Install a version

As `deploy`:

```bash
RELEASE=/opt/fortinet-dashboard/releases/$(date +%Y%m%d-%H%M)
git clone --depth 1 --branch [release tag] [repository] "$RELEASE"
cd "$RELEASE"
npm ci
npm run build
ln -s /etc/fortinet-dashboard/app.env .env.production.local
sudo chown -R deploy:dashboard "$RELEASE" && sudo chmod -R g+rX,o-rwx "$RELEASE"
sudo install -d -o dashboard -g dashboard -m 750 "$RELEASE/.next/cache"
```

Keep the development packages installed: the build and the ledger commands use them.

## 7. Move the data (first deployment only)

### Claude spend ledger

The recorded spend must move with the application. **Do not create a new ledger while the old one exists.**

1. Stop using Ask AI on the old computer.
2. Note the current total there: `npm run ledger -- status`. For a ledger that has only been used locally this reports "not prepared for production", which is expected; read `spentUsd` in `data/anthropic/ledger.json` instead.
3. Copy the file and compare checksums (`sha256sum`) on both sides:

   ```bash
   scp data/anthropic/ledger.json deploy@reports.example.com:/tmp/ledger-import.json
   ```

4. On the server, in the release folder:

   ```bash
   sudo install -o dashboard -g dashboard -m 600 /tmp/ledger-import.json /var/lib/fortinet-dashboard/ledger-import.json
   sudo -u dashboard npm run ledger -- migrate --from /var/lib/fortinet-dashboard/ledger-import.json
   sudo -u dashboard npm run ledger -- status
   ```

5. Check that the number of requests and the spent amount are the same as before. Then delete both import copies, and do not use the old ledger again.

`migrate` checks every record, keeps all of them, refuses to replace an existing ledger and never changes the source file.

`npm run ledger -- init --already-spent-usd <amount>` is only for a system that has never had a ledger. Any spend shown in the Anthropic Console must be entered.

### Semrush snapshots

Copy only the snapshots and the usage record. Leave the `diagnostics` folder behind.

```bash
scp data/fortinet/semrush/{2026-11.json,current.json,usage-ledger.json} deploy@reports.example.com:/tmp/
# on the server
sudo install -d -o dashboard -g dashboard -m 700 /var/lib/fortinet-dashboard/fortinet /var/lib/fortinet-dashboard/fortinet/semrush
sudo install -o dashboard -g dashboard -m 600 /tmp/2026-11.json /tmp/current.json /tmp/usage-ledger.json /var/lib/fortinet-dashboard/fortinet/semrush/
rm /tmp/2026-11.json /tmp/current.json /tmp/usage-ledger.json /tmp/ledger-import.json
```

This uses no Semrush units.

## 8. Run the application

`/etc/systemd/system/fortinet-dashboard.service`:

```ini
[Unit]
Description=Fortinet reporting dashboard
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
User=dashboard
Group=dashboard
WorkingDirectory=/opt/fortinet-dashboard/current
Environment=NODE_ENV=production
Environment=NODE_OPTIONS=--max-old-space-size=4096
ExecStart=/usr/bin/node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3000
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=120
MemoryMax=6G
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/fortinet-dashboard /var/lib/fortinet-dashboard-guard /opt/fortinet-dashboard/releases

[Install]
WantedBy=multi-user.target
```

Start Node directly, as above, and not through `npm start`, so that the stop signal reaches the application. On a stop it accepts no new AI request and finishes the ones in progress; `TimeoutStopSec` allows for the 60-second AI timeout.

```bash
ln -sfn "$RELEASE" /opt/fortinet-dashboard/current
cd /opt/fortinet-dashboard/current && sudo -u dashboard npm run production:check
sudo systemctl daemon-reload && sudo systemctl enable --now fortinet-dashboard
curl -s http://127.0.0.1:3000/api/health
```

`production:check` must end with "Ready to start." It contacts no service and shows no secrets.

### Nginx and HTTPS

`/etc/nginx/sites-available/fortinet-dashboard`:

```nginx
limit_req_zone $binary_remote_addr zone=login:10m rate=10r/m;
limit_req_zone $binary_remote_addr zone=app:10m rate=20r/s;

server {
    listen 80;
    listen [::]:80;
    server_name reports.example.com;

    client_max_body_size 1m;
    server_tokens off;

    # Set by Nginx and never taken from the visitor: the sign-in limit depends on it.
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_connect_timeout 5s;
    proxy_read_timeout 180s;

    location = /api/auth/login {
        limit_req zone=login burst=10 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:3000;
    }
    location / {
        limit_req zone=app burst=60 nodelay;
        proxy_pass http://127.0.0.1:3000;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/fortinet-dashboard /etc/nginx/sites-enabled/
sudo rm /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d reports.example.com --redirect
sudo certbot renew --dry-run
```

After HTTPS works, add `add_header Strict-Transport-Security "max-age=31536000" always;` to the HTTPS server block. Sign-in requires HTTPS, because the session cookie is only sent over secure connections.

If a CDN or another proxy is placed in front, configure Nginx's `real_ip` settings first. Otherwise all visitors share one sign-in limit.

### Monitoring

Point an external monitor at `https://reports.example.com/api/health`. It returns 200 when everything works and 503 otherwise, with `ok` or `unavailable` for each of these:

| Check | `unavailable` means |
|---|---|
| `application` | The server is stopping |
| `storage` | The data directory is missing or not writable |
| `ledger` | Ask AI is blocked; the dashboard still works |
| `configuration` | A required setting is missing |

The reasons are only in the server log: `journalctl -u fortinet-dashboard`. A 503 should alert a person. Do not use it to restart the server automatically, because a restart does not repair a ledger.

## 9. Backup and restore

### How used budget is protected

Every ledger change increases a sequence number. The **guard file** remembers the latest sequence and spend. If an older ledger is put in place, the two no longer match and paid requests stay blocked. This only works if the guard file is **not** restored along with the ledger, so keep it out of all backups.

### Daily backup

`/etc/cron.d/fortinet-dashboard-backup`:

```
15 2 * * * dashboard cd /opt/fortinet-dashboard/current && npm run --silent ledger -- backup --to /var/lib/fortinet-dashboard/backups
```

Then copy `/var/lib/fortinet-dashboard` (without the guard folder) to the off-server location every day, encrypted, for example with `restic`. Keep at least 30 days. Test a restore every quarter.

### Restore the ledger

1. Stop the application: `sudo systemctl stop fortinet-dashboard`.
2. Read the total spend for this API key in the Anthropic Console.
3. Restore, entering that amount:

   ```bash
   sudo -u dashboard npm run ledger -- restore --from [backup file] --confirmed-spend-usd [amount]
   ```

4. Check `npm run ledger -- status`, then start the application.

The restored total is never lower than the highest of: the backup, the ledger being replaced, the guard file and the amount you entered. The difference is recorded as an adjustment, and the replaced file is kept.

### Restoring a whole-server snapshot

A provider snapshot restores the ledger **and** the guard file together, so the application cannot notice that they are old. After restoring one:

1. Before the application serves users, set `AI_CLIENT_DATA_AUTHORIZED=false` and restart it. Ask AI is then off.
2. Run `ledger backup`, then `ledger restore` from that backup with the spend shown in the Anthropic Console.
3. Turn Ask AI on again.

The spend limit in the Anthropic Console is the last line of defence, because it does not depend on this server.

## 10. Deploy a new version

1. `npm run ledger -- backup --to /var/lib/fortinet-dashboard/backups`
2. Install the new version (section 6). Users are not affected yet.
3. In the new folder: `sudo -u dashboard npm run production:check`
4. Switch and restart:

   ```bash
   ln -sfn "$RELEASE" /opt/fortinet-dashboard/current
   sudo systemctl restart fortinet-dashboard
   curl -s http://127.0.0.1:3000/api/health
   ```

5. Sign in, open the dashboard and download one report.

A restart takes a few seconds and clears reports held in memory. Users who open an earlier Ask AI report are told to ask the question again. Sign-ins and spend are kept.

### Roll back

```bash
ln -sfn /opt/fortinet-dashboard/releases/[previous] /opt/fortinet-dashboard/current
sudo systemctl restart fortinet-dashboard
```

**Never roll back the data directory with the application.** Keep the last three versions. Do not go back to a version from before December 2026: it has no ledger protection.

## 11. Memory limits

The defaults suit 8 GB. Stored data is limited by its size:

| Setting | Default | Holds |
|---|---|---|
| `GSC_CACHE_MAX_MB` | 384 | Search Console rows for follow-up questions |
| `DATASET_STORE_MAX_MB` | 512 | Tables behind downloads and paging |
| `CONTEXT_STORE_MAX_MB` | 64 | Earlier answers |
| `DASHBOARD_CACHE_MAX_MB` | 64 | Dashboard data, compressed |
| `LARGE_REQUEST_CONCURRENCY` | 2 | Large retrievals at the same time |

Together these allow about 1 GB of stored data, leaving about 3 GB of the 4 GB Node.js limit for work in progress. If the log often shows `[server] busy`, reduce the first two before increasing the concurrency.

## 12. If something is wrong

| Symptom | Cause and action |
|---|---|
| "AI service is temporarily unavailable" | See `[api/claude/ask] budget blocked:` in the log. It names the reason: budget cap, or a missing, damaged or outdated ledger. |
| `ledger missing` | Check that the data disk is mounted. Do not run `init`; restore a backup. |
| `outdated ledger` or `different ledger` | An old copy was put in place. Follow "Restore the ledger". |
| `ledger damaged` | Keep the file for investigation, then follow "Restore the ledger". |
| "Too many sign-in attempts" for everyone | Check `TRUST_PROXY=true` and the `X-Real-IP` line in Nginx. A restart clears the limits. |
| Sign-in works but the page asks again | The site is opened over HTTP. Use HTTPS. |
