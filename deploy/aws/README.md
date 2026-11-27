# deploy/aws: the Lightsail kit (one instance, PM2, nginx, managed MySQL)

The step by step guide is [docs/DEPLOY_AWS.md](../../docs/DEPLOY_AWS.md). This folder holds the files it installs on the server. There are no secrets in here: the real settings file is `backend/.env` on the server only.

| File | Goes to (on the server) | What it is |
| --- | --- | --- |
| `nginx-crawlup.conf` | `/etc/nginx/sites-available/crawlup` | three plain port 80 server blocks (crawlup.in and www, tenant.crawlup.in, api.crawlup.in); certbot adds TLS |
| `backend.env.example` | template for `/home/ubuntu/crawlup/backend/.env` | every setting, with comments |
| `systemd/crawlup-job@.service` | `/etc/systemd/system/` (placeholders filled by `sed`) | runs one job once, as the deploy user, from the backend folder |
| `systemd/crawlup-<job>.timer` | `/etc/systemd/system/` | when each job runs (UTC, IST in the comment): rent_generation, otp_cleanup, screenshot_cleanup, import_cleanup, px_cleanup, utility_fixed_bills, rent_reminders, and the optional db_backup |
| `../../ecosystem.config.cjs` | `/home/ubuntu/crawlup/` | PM2: the `crawlup-api` app (the OCR app is only added when `ocr-service/.venv` exists) |
| `legacy-ec2/` | not used | the earlier EC2 plus systemd plus S3 kit, kept for reference |
