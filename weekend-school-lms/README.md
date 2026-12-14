# Weekend School LMS

Role-based learning platform MVP for weekend-school learners, teachers, and administrators.

## Run locally

Use Node.js 20.18 or newer. From this directory, start the API and frontend in separate terminals:

```sh
npm run dev
npm run frontend
```

Open the Vite URL shown in the frontend terminal. The Vite development server proxies `/api` to the API on port 4000 so the HTTP-only JWT session cookie stays same-origin.

The API development command loads an optional `.env` file. Copy `.env.example` to `.env`, generate a random `JWT_SECRET` of at least 32 bytes, and fill in any local integration settings there. `.env` is ignored by Git; do not share or commit it.

Run the backend integration tests with `npm run test:backend` and the frontend component/accessibility tests with `npm run test:frontend`. Backend tests use temporary SQLite databases and leave the demo data untouched.

Set `JWT_SECRET` to a randomly generated value of at least 32 bytes in every environment (`openssl rand -base64 48` is suitable). Startup fails if it is missing or too short; there is no built-in signing key. `npm run dev` selects development mode and `npm start` selects production mode. Production cookies require HTTPS. Set `FRONTEND_ORIGINS` to the exact allowed frontend origins. On the first start with an empty production database, provide `INITIAL_ADMIN_EMAIL` and an `INITIAL_ADMIN_PASSWORD` of at least 16 characters. The app creates only that admin account, rejects reserved demo-account addresses, and refuses production startup if local demo accounts are present; remove the bootstrap variables after initialization.

Demo users are never created during normal startup. To initialize a fresh development database only, run `npm run seed:demo` before `npm run dev`; the seed command refuses production mode. The server also refuses to start if `NODE_ENV` is omitted or is not `development`, `test`, or `production`.

The unauthenticated `GET /api/health` endpoint checks API and SQLite availability and returns `503` if the database is unavailable. API requests emit structured stdout logs with request ID, method, path, status, and duration; query strings, cookies, and request bodies are excluded.

Create a consistent local SQLite snapshot with `npm run backup:database`. Set `DATABASE_PATH` if the live database is outside its default location, or `BACKUP_DIRECTORY` to choose where the copy is written. Backup files use restrictive permissions and are ignored by Git; copy them to protected off-host storage and periodically verify that they can be restored.

Admins can review recent account, enrollment, teacher-assignment, timetable, and announcement changes under **Audit log**. Entries are stored with the database and contain identifiers/change metadata, not passwords or announcement/message content.

To enable Google sign-in, create a Google OAuth web client and set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, and `FRONTEND_URL` in the environment or local `.env` file. Register the exact redirect URI with Google; locally use `http://localhost:5173/api/auth/google/callback`. Restart the API after changing `.env`; the Google button appears once all three OAuth values are configured. Google is added alongside email/password sign-in. The backend verifies Google's signed identity token and verified email, links matching existing accounts, and creates new accounts as learners using the selected grade and subjects. Admin and teacher accounts remain admin-provisioned. The frontend only starts the redirect; it does not verify identities or create accounts.

To enable password recovery, create a Google OAuth client dedicated to backend automation (separate from Google sign-in) and set `GOOGLE_AUTOMATION_CLIENT_ID`, `GOOGLE_AUTOMATION_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `GMAIL_SENDER`, and the public frontend `FRONTEND_URL`. Grant only the `https://www.googleapis.com/auth/gmail.send` scope to the Gmail refresh token and create it with offline access for the mailbox used as `GMAIL_SENDER`. Keep credentials in the deployment secret manager, never in source control. The backend sends one-time reset links that expire after one hour; only a SHA-256 token hash is stored, successful resets invalidate existing sessions, and request responses do not disclose whether an email belongs to an account. Password recovery remains disabled until all Gmail settings are configured.

For encrypted off-site snapshots, reuse the automation OAuth client credentials, but create a separate `GOOGLE_DRIVE_REFRESH_TOKEN` granted only the `https://www.googleapis.com/auth/drive.file` scope, and set `BACKUP_ENCRYPTION_KEY`. Generate the 32-byte encryption key with `openssl rand -base64 32`; store it in the deployment secret manager and a separate protected key-recovery location, not in Drive or the repository. Gmail and Drive refresh tokens must each have offline access for their single required scope. The Drive API creates visible `.db.enc` files that only this OAuth app can access. Backups are encrypted locally with AES-256-GCM before upload; without the encryption key they cannot be restored.

Run an upload with `npm run backup:drive`. Schedule it with the host's scheduler, for example daily at 02:15 using cron:

```cron
15 2 * * * cd /path/to/weekend-school-lms && /usr/bin/npm run backup:drive >> /var/log/weekend-school-backup.log 2>&1
```

Configure the scheduler to inject the database path and secrets securely; cron does not automatically load `.env`, and secrets should not be placed directly in the crontab. Uploaded backups are retained in Drive until an administrator deletes them.

To restore, select the backup's file ID in Google Drive, stop the LMS service, and run `npm run restore:drive -- <GOOGLE_DRIVE_BACKUP_FILE_ID>` with the same `DATABASE_PATH`, OAuth credentials, and encryption key. The restore command checks AES-GCM authentication and the required LMS tables before replacing the database, preserves the previous database and any WAL sidecars under `.pre-restore-*` names, and sets the restored file to owner-only permissions. Start the service again after confirming the restored database. Drive downloads are limited to 512 MiB by default.

## Docker and Kubernetes deployment

The production image builds the frontend and runs the API plus static frontend as one service. It runs as a non-root user and expects the database and uploaded files on persistent storage. SQLite is configured for one application replica; do not scale it horizontally. A multi-replica deployment requires moving SQLite to a server database and uploads to shared object storage first.

```mermaid
flowchart LR
  Browser --> TLS[HTTPS proxy or Ingress]
  TLS --> App[Single LMS container]
  App --> Data[(Persistent volume<br/>SQLite and uploads)]
  Backup[Scheduled backup job] --> Data
  Backup --> Drive[Encrypted Google Drive backup]
```

### Docker Compose on a VPS

Point your domain's DNS A record at the VPS and allow inbound TCP ports 80 and 443. Install Docker Engine and the Docker Compose plugin, copy `.env.example` to `.env`, then set a random `JWT_SECRET` (at least 32 bytes), `DOMAIN`, and `APP_PUBLIC_URL` to the same public host (for example, `lms.example.com` and `https://lms.example.com`). Set `INITIAL_ADMIN_EMAIL` and a unique `INITIAL_ADMIN_PASSWORD` for the first boot. Keep `.env` private; it is excluded from Docker builds and Git. Set `GOOGLE_REDIRECT_URI` to `https://<your-domain>/api/auth/google/callback` when enabling Google sign-in.

Start the app and HTTPS reverse proxy with:

```sh
docker compose up --build -d
docker compose ps
```

Caddy obtains and renews the public TLS certificate once DNS points to the VPS. For local container testing, `DOMAIN=localhost` uses Caddy's local CA, which browsers may not trust automatically. The application container is not published directly to the internet; Caddy is the only public service. After the first successful admin bootstrap, remove `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD` from `.env` and recreate the app container. SQLite data, uploads, and Caddy certificates use persistent Docker volumes. Trigger a remote backup with `docker compose run --rm app node server/backup-google-drive.js` after configuring Drive credentials.

### Kubernetes on a single VPS

The manifests in `k8s/` target a single-node K3s cluster with its Traefik ingress controller and a default `ReadWriteOnce` storage class. Replace `lms.example.com` in `k8s/configmap.yaml` and `k8s/ingress.yaml` with your domain; DNS must point to the VPS. The Ingress requests a TLS certificate from a cert-manager `ClusterIssuer` named `letsencrypt-prod`, so install/configure cert-manager and that issuer first. Kubernetes cannot provide a publicly trusted certificate until you have a domain.

Build and import the image into K3s's container runtime:

```sh
docker build -t weekend-school-lms:local .
docker save weekend-school-lms:local | sudo k3s ctr images import -
```

Create the namespace and secrets from protected files outside the repository. The app secret file should contain `JWT_SECRET`, the temporary initial-admin credentials, and any Google/Gmail settings you configure. The separate Drive-backup secret file should contain only `GOOGLE_AUTOMATION_CLIENT_ID`, `GOOGLE_AUTOMATION_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN`, and `BACKUP_ENCRYPTION_KEY`.

```sh
kubectl apply -f k8s/namespace.yaml
kubectl create secret generic weekend-school-secrets -n weekend-school --from-env-file=/secure/path/lms-secrets.env
kubectl apply -k k8s/
```

After the first admin is created, remove the initial-admin entries from the secure file, update the Kubernetes Secret with `kubectl create secret generic weekend-school-secrets -n weekend-school --from-env-file=/secure/path/lms-secrets.env --dry-run=client -o yaml | kubectl apply -f -`, then restart the deployment. When Drive credentials are ready, create `weekend-school-drive-backup-secrets` from `/secure/path/drive-backup-secrets.env` with `kubectl create secret generic weekend-school-drive-backup-secrets -n weekend-school --from-env-file=/secure/path/drive-backup-secrets.env`; enable the suspended CronJob with `kubectl patch cronjob weekend-school-drive-backup -n weekend-school -p '{"spec":{"suspend":false}}'`. The PVC persists SQLite data and uploads, but should be backed up off-cluster. Keep the single replica and `Recreate` strategy to avoid concurrent access to SQLite.

## Teacher workflows

- **Content and past papers:** Open the grade–subject card under **My subjects**. Use **Learning content** for lessons, homework, classwork, and video links; use **Past papers** to separately organize exam papers for that grade and subject. Both workflows accept PDF/images and HTTP(S) links and only share with learners enrolled in that subject and grade.
- **Written-test results:** From the same subject workspace, open **Written-test results**, enter a test name, total marks, and date, then add marks individually or import a CSV with `email,marks` headers and optional `feedback`. CSV emails must match learners enrolled in the selected class. Marks are checked against the test total before saving.
- **Timetables:** Admins schedule weekly Saturday sessions from a selected start date, for a teacher and one of that teacher’s assigned grade-subject pairs. Classes use fixed two-hour slots (08:30, 12:00, 14:10, and 16:20); lunch is 11:00–12:00, with ten-minute breaks between later classes. Teachers and learners see today and the next four weeks on their overview, and can select a date to view that day’s timetable. Overlapping recurring sessions for the teacher or grade are rejected.
- **Attendance:** Teachers and admins select a grade, subject, and session date, mark each enrolled learner present, absent, or late, and save the class roster. Learners can view their read-only attendance history by date and subject.
- **Reports:** Teachers and admins can review class attendance by date range, learner attendance and test results, and assessment summaries. Learners can view their own attendance and results summary. Report access follows the same role and teacher-assignment restrictions as other class data.
- **Class management:** Admins can update a learner’s grade and subject enrollment, edit teacher grade-subject assignments, and view class rosters. Historical attendance remains available after enrollment changes.
- Learners can access their class resources and their own published test results. Teachers can only publish to assigned grade-subject pairs.

Uploaded files are stored under `server/uploads/` and are served through an authenticated, class-checked download endpoint. They are intentionally excluded from Git.

## Local demo accounts

These accounts exist only in a development database explicitly initialized with `npm run seed:demo`.

- Learner: `learner@weekendschool.edu` / `Learner123!`
- Teacher: `teacher@weekendschool.edu` / `Teacher123!`
- Admin: `admin@weekendschool.edu` / `Admin123!`
