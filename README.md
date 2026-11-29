# Tuition Center App

A lightweight, mobile-friendly app for a tuition center. It handles:

- **Fees**: monthly fee per class, automatic monthly dues, partial and advance payments, quick collection, PDF receipts, cancelling wrong receipts
- **Attendance**: per class per day, everyone Present by default, tap the absentees
- **Tests & marks**: teachers enter scores, and students see their progress against the class average
- **Reports**: collections, daily totals, pending dues, class-wise summary, attendance and marks, filtered by Today / Yesterday / Last 7 days / Last 30 days / This month / Last month / This year / Custom, and exportable as **CSV, Excel (.xlsx) or PDF**
- **Three roles**: Admin (everything), Teacher (attendance and marks for assigned classes only, no fees), Student/Parent (own fees, receipts, attendance and marks)

Stack: Node.js + Express, SQLite (`better-sqlite3`), EJS server-rendered pages, PDFKit, ExcelJS, Chart.js. No build step.

---

## 1. Run it on your PC (to try it out)

You need **Node.js 20 or newer** ([nodejs.org](https://nodejs.org), LTS version).

```bash
cd tuition-app
npm install
npm run seed      # optional: loads demo data (147 students, payments, attendance, marks)
npm start
```

Open http://localhost:3000.

| Demo login | Password | Role |
|---|---|---|
| `admin` | `admin123` | Admin |
| `teacher1` | `teacher123` | Teacher for 9-A, 9-B, 10-A |
| `9A01` | `student123` | Student |

To try it on your phone, connect it to the same Wi-Fi and open `http://<your-PC-IP>:3000`.

To start with real data, delete the `data` folder and run `npm start`. An `admin` account is created with password `admin123` (or `ADMIN_PASSWORD` from `.env`), and you'll be asked to change it on first login.

### Run the automated tests

From the project directory, run `npm test`. The scenario suite uses an isolated temporary database and covers login, permissions, students, attendance, fees, tests and marks, reports, class settings, user management, and the student portal.

See [TEST-REPORT.md](./TEST-REPORT.md) for the test data, positive and negative scenarios, and latest results.

---

## 2. Deploy on the Ubuntu VPS

The commands below assume Ubuntu 22.04/24.04, a domain (e.g. `tuition.example.com`) pointing at the VPS, and SSH access as a sudo user.

### 2.1 Install Node.js, Nginx and build tools

```bash
sudo apt update
sudo apt install -y nginx build-essential python3 curl
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v   # should print v22.x
```

### 2.2 Copy the app and install

```bash
sudo useradd --system --create-home --shell /usr/sbin/nologin tuition
sudo mkdir -p /opt/tuition-app
# Copy the project (without node_modules and data) from your PC, e.g. with scp:
#   scp -r tuition-app/* user@your-vps:/tmp/tuition-app/
sudo cp -r /tmp/tuition-app/. /opt/tuition-app/
cd /opt/tuition-app
sudo npm ci --omit=dev || sudo npm install --omit=dev
sudo cp .env.example .env
sudo nano .env            # set ADMIN_PASSWORD, keep HOST=127.0.0.1
sudo chown -R tuition:tuition /opt/tuition-app
```

> Don't copy `node_modules` from Windows. `better-sqlite3` is a native module and has to be installed on the server itself.

### 2.3 Run it as a service (auto-start, auto-restart)

```bash
sudo cp deploy/tuition-app.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now tuition-app
sudo systemctl status tuition-app     # should be "active (running)"
journalctl -u tuition-app -f          # live logs
```

### 2.4 Nginx + HTTPS

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/tuition-app
sudo sed -i 's/tuition.example.com/YOUR.DOMAIN/' /etc/nginx/sites-available/tuition-app
sudo ln -s /etc/nginx/sites-available/tuition-app /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d YOUR.DOMAIN
```

Once HTTPS works, set `COOKIE_SECURE=true` in `/opt/tuition-app/.env` and run `sudo systemctl restart tuition-app`.

Firewall (if using ufw): `sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable`.

### 2.5 Nightly backups

```bash
sudo crontab -u tuition -e
# add this line:
30 2 * * * /opt/tuition-app/deploy/backup.sh
```

Backups go to `/opt/tuition-app/backups` (kept for 30 days). Copy them off the server now and then. Admins can also download a backup any time from **Settings → Download backup**.

To restore: stop the app, replace `data/tuition.db` with the backup (gunzip first), delete any `tuition.db-wal` / `tuition.db-shm` files, then start the app.

### 2.6 Updating the app later

```bash
cd /opt/tuition-app
# copy the new files in (keep data/ and .env)
sudo npm install --omit=dev
sudo chown -R tuition:tuition /opt/tuition-app
sudo systemctl restart tuition-app
```

---

## 3. How it works

### Fees
- Each class (8-A … 10-D) has a monthly fee (**Classes & fees** page). A student can have a custom fee (discount/scholarship) on their profile.
- On the 1st of every month (checked hourly), a due is added for every active student, from their joining month onward. Changing a fee only affects future months.
- Payments clear the **oldest** dues first. Paying less gives a "Partial" month; paying more becomes advance credit that covers the following months automatically.
- Every payment gets a receipt number like `RCT-2026-0001` (prefix set in **Settings**). Receipts can be downloaded as PDF or shared from a phone (WhatsApp etc.).
- A wrong entry can be **cancelled** with a reason (the receipt stays, marked cancelled, so numbering is never broken).
- Marking a student as **left** stops new monthly dues.

### Attendance
- Per class per day. Teachers can mark or fix attendance for the last 7 days; admins for any past date.

### Logins
- **Admins** create teacher accounts (**Users**) and assign classes.
- Student logins are created when adding a student (username = roll no.). A temporary password is shown once; the student sets their own at first login. Admins can reset it from the student's profile.
- Forgot the admin password? On the server: `cd /opt/tuition-app && sudo -u tuition npm run reset-password -- admin NEWPASSWORD`

### Useful commands
| Command | What it does |
|---|---|
| `npm start` | Run the app |
| `npm run seed` | Load demo data (only if no students exist) |
| `npm run seed -- --force` | **Wipe** students/fees/attendance/marks and reload demo data |
| `npm run create-admin -- name password` | Create (or reset) an admin |
| `npm run reset-password -- username password` | Reset any user's password |

### Project layout
```
server.js            app setup and route wiring
src/db.js            SQLite schema and first-run defaults
src/fees.js          dues, payment allocation, receipts
src/reports.js       report definitions (shared by screen + exports)
src/pdf.js           receipt and report PDFs
src/routes/*.js      pages per area
views/               EJS templates
public/              CSS, JS, icons, PWA manifest
deploy/              systemd, Nginx, backup script
data/tuition.db      the database (created automatically)
```
