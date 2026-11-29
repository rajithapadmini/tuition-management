# Project instructions

## Deployment

- Server: `187.127.162.81` (Ubuntu 26.04); SSH user: `prajithav76`.
- App: `tuition`; listen on `127.0.0.1:3600`; public address: `https://prajithav76.dhilber.in`.
- Paths:
  - Code: `/home/prajithav76/apps/tuition/`
  - Database: `/home/prajithav76/data/tuition/tuition.db`
  - Backups: `/home/prajithav76/data/tuition/backups/`
  - Environment and secrets: `/home/prajithav76/.config/tuition.env` (mode `600`)
  - User service: `/home/prajithav76/.config/systemd/user/tuition.service`

### First deployment

1. Push the app and its `package.json` and `package-lock.json` to GitHub. Do not commit `.env`, secrets, database files, or `node_modules`.
2. Clone the repository to `~/apps/tuition/` (use HTTPS for a public repository or a read-only deploy key for a private repository).
3. Run `npm ci` in the code directory. This app has no build step.
4. Configure `tuition.env` with `PORT=3600`, `HOST=127.0.0.1`, `NODE_ENV=production`, `COOKIE_SECURE=true`, and `DB_PATH=/home/prajithav76/data/tuition/tuition.db`. Set `ADMIN_PASSWORD` and a random `SESSION_SECRET` there; never print or commit either secret.
5. Copy `deploy/tuition-app.service` to `~/.config/systemd/user/tuition.service`, then run `systemctl --user daemon-reload && systemctl --user enable --now tuition`.
6. Verify `systemctl --user status tuition --no-pager`, `curl -s http://127.0.0.1:3600`, and the public address.
7. Add the guide's daily SQLite backup command to the user's crontab. Keep 14 days of backups:

```sh
(crontab -l 2>/dev/null; echo '18 21 * * * sqlite3 /home/prajithav76/data/tuition/tuition.db ".backup /home/prajithav76/data/tuition/backups/tuition-$(date +\\%F).db" && find /home/prajithav76/data/tuition/backups -name "*.db" -mtime +14 -delete') | crontab -
```

### Updates

After changes are pushed to GitHub:

```sh
cd ~/apps/tuition && git pull && npm ci && systemctl --user restart tuition
```

Then check the service status and public address again.

### Server rules

- Never use `sudo`, `apt`, or `npm install -g`. If root access is needed, stop and ask the instructor.
- Stay inside `/home/prajithav76`; never read, change, stop, or kill anything not created for this app.
- Bind only to `127.0.0.1` and use the assigned port `3600`. Do not use `0.0.0.0` or another port.
- Do not change the web server, firewall, or DNS.
- Keep secrets only in `~/.config/tuition.env` with mode `600`; never put them in Git or this file.
- Run the app only as a `systemctl --user` service.
