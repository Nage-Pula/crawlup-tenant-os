# Deploying CrawlUP to AWS (staging, one small instance)

Written for Nage, doing the console steps by hand. Plain steps in order, each with a checklist. Replaces [DEPLOY_MILESWEB.md](DEPLOY_MILESWEB.md).

**What is verified and what is not.** The repo side of this kit was tested on a Mac: the S3 driver against a fake client, the database TLS settings against a MySQL 8.4.13 that forces TLS, the production environment checks, the Nginx files on a real nginx 1.24.0 (the version Ubuntu 24.04 ships) serving the real release package in front of the real API, the release, switch and rollback script on a simulated server, ShellCheck on every script. **Nothing here was run on AWS.** Every console click, IAM rule and Ubuntu package name is written from documentation and is marked **(unverified)** where a wrong guess would stop you. Section 17 lists them all. If a step differs from what you see, trust the console and fix this file.

No AWS keys, passwords or domain credentials belong in this repo, in a chat, or in a script. The server gets its AWS access from an **instance role**, never from keys.

---

## 0. The picture

```
Phone / browser
   |  https://app.crawlup.in  (static files)        https://api.crawlup.in  (JSON, images)
   v                                                  v
 Elastic IP --> EC2 (Ubuntu 24.04, t3.small) ----------------------------------------+
                 Nginx :80/:443  (TLS from Let's Encrypt, headers, caching, limits)  |
                   |-- app.crawlup.in -> /srv/rentos/current/web  (Vite build)       |
                   '-- api.crawlup.in -> 127.0.0.1:4000  (Node 22, systemd rentos-api)|
                 systemd timers -> rentos-job@<job>  (rent_generation, rent_reminders, otp_cleanup, screenshot_cleanup)
                 instance role --> S3 screenshots bucket (private)  and  S3 backups bucket (private)
                 port 3306, TLS, verified certificate --> RDS MySQL 8.4 (private subnets)
```

| Thing | Decided value |
| --- | --- |
| Region | `ap-south-1` (Mumbai) |
| Server | one EC2 instance, Ubuntu 24.04 LTS, Elastic IP, clock in UTC |
| Web server | Nginx and certbot (Let's Encrypt), no load balancer, no CloudFront, no containers |
| API | Node 22 under systemd, user `rentos`, listens on `127.0.0.1:4000` only |
| Database | RDS MySQL 8.4, private subnets, encrypted storage, TLS required, reachable only from the EC2 security group |
| Files | two private S3 buckets (screenshots, backups) reached through the instance role |
| Names | `app.crawlup.in` (web app), `api.crawlup.in` (API). `crawlup.in` itself is reserved for the company site (Brick L1): do not point it anywhere |
| Secrets | `/etc/rentos/backend.env`, mode 600, owned by `rentos`, read by systemd |
| Login | SMS is not built yet (DLT pending), so owners are created with a command and sign in with phone plus password (section 11) |

Names used below. Change them if you like, but use the same ones everywhere.

| Placeholder | Meaning |
| --- | --- |
| `YOUR_IP` | your public IP, from https://checkip.amazonaws.com |
| `EIP` | the Elastic IP of the server |
| `RDS_ENDPOINT` | the database host name RDS shows, like `rentos-staging-db.abcd1234.ap-south-1.rds.amazonaws.com` |
| `crawlup-staging-screenshots`, `crawlup-staging-backups` | the two bucket names. Bucket names are global: if one is taken, add a suffix (for example `-7k2`) and use that name everywhere |

---

## 1. Before you start

- [ ] An AWS account with MFA on the root user, and an admin IAM user (or IAM Identity Center user) for daily work. Do not work as root.
- [ ] Console region set to **Asia Pacific (Mumbai) ap-south-1** (top right).
- [ ] You can edit DNS for `crawlup.in` (at your registrar or in Route 53).
- [ ] An email address for alarms and Let's Encrypt expiry notices.
- [ ] On your Mac: Node 22, the repo, `ssh`, `scp`, `curl`. Nothing else.

Rough running cost, to check in the AWS pricing calculator (**unverified**): a t3.small, a db.t4g.micro with 20 GB, a public IPv4 address, a little S3, and the alarms come to roughly 35 to 50 US dollars a month.

---

## 2. Network: VPC, subnets, security groups

One small VPC of its own, so nothing else can reach the database.

1. Console > **VPC** > **Create VPC** > choose **VPC and more**.
2. Fill in:
   - Name tag auto-generation: `rentos-staging`
   - IPv4 CIDR: `10.20.0.0/16`
   - Number of Availability Zones: **2** (RDS needs subnets in two zones even for one instance)
   - Public subnets: **2**, private subnets: **2**
   - NAT gateways: **None** (a NAT gateway costs money and nothing here needs it)
   - VPC endpoints: **S3 Gateway** (free, keeps S3 traffic on the AWS network)
   - Enable DNS hostnames and DNS resolution: both ticked
3. **Create VPC**. Wait for the workflow to finish.

Security groups (VPC > **Security groups** > **Create security group**), both in the `rentos-staging` VPC:

| Name | Inbound rules | Outbound |
| --- | --- | --- |
| `rentos-web-sg` | 80 from `0.0.0.0/0` and `::/0`. 443 from `0.0.0.0/0` and `::/0`. **22 from `YOUR_IP/32` only** (in the console choose Type SSH, Source **My IP**) | default (all) |
| `rentos-db-sg` | **3306 from the security group `rentos-web-sg`** (Source type: Custom, then pick the group). No other rule | default |

- [ ] The VPC has 2 public and 2 private subnets and no NAT gateway.
- [ ] `rentos-web-sg` has no rule open to the world on port 22 and none on 3306.
- [ ] `rentos-db-sg` has exactly one inbound rule, 3306 from `rentos-web-sg`.

Your IP changes at home and on mobile data. When SSH stops working, update the SSH rule. If you would rather not depend on an IP, use Session Manager instead (section 7, note).

---

## 3. RDS MySQL 8.4

### 3.1 DB subnet group and parameter group

1. RDS > **Subnet groups** > **Create DB subnet group**: name `rentos-staging-db-subnets`, VPC `rentos-staging`, Availability Zones the two you used, subnets: **the two private ones** (their route tables have no internet gateway route).
2. RDS > **Parameter groups** > **Create parameter group**: family **mysql8.4**, type DB Parameter Group, name `rentos-mysql84`. Open it > **Edit** and set:

| Parameter | Value | Why |
| --- | --- | --- |
| `require_secure_transport` | `1` | the server refuses any connection without TLS |
| `time_zone` | `UTC` | the app already sets UTC per connection; this keeps tools consistent |

Leave `sql_mode` alone: the RDS default for 8.4 (strict, `ONLY_FULL_GROUP_BY`, `NO_ZERO_DATE` and the rest) is what the full test suite passed with (section 14). Leave `lower_case_table_names` alone too: on Linux RDS it is `0` (table names are case sensitive) and the repo has a test that checks every table name (section 14).

### 3.2 Create the database

RDS > **Databases** > **Create database**:

- Creation method **Standard create**. Engine **MySQL**, engine version the latest **8.4.x**.
- Templates **Dev/Test**. Availability **Single DB instance** (staging).
- DB instance identifier `rentos-staging-db`.
- Credentials: master username `rentos_admin`. Master password: let AWS **manage it in Secrets Manager**, or **Self managed** with a password you generate and keep in your password manager. Never paste it into a file in the repo or into a chat.
- Instance class: burstable **db.t4g.micro** (move up to small if CPU credits run out).
- Storage: **gp3**, 20 GiB, tick **Enable storage autoscaling** with a maximum of 50 GiB.
- Connectivity: VPC `rentos-staging`, DB subnet group `rentos-staging-db-subnets`, **Public access: No**, VPC security group **`rentos-db-sg`** (remove the default one), the Availability Zone you launch EC2 in (for example `ap-south-1a`).
- Database authentication: **Password authentication**.
- Additional configuration:
  - Initial database name: **leave empty** (the next step creates it with the right character set).
  - DB parameter group **`rentos-mysql84`**.
  - Backup: automated backups on, **retention 7 days**, a backup window in your quiet hours (for example 20:00 to 21:00 UTC, which is 01:30 to 02:30 IST), **Copy tags to snapshots** ticked.
  - Encryption: **Enable encryption** (default `aws/rds` key is fine).
  - Monitoring: leave Performance Insights and Enhanced Monitoring off for staging (they cost extra).
  - Maintenance: **Enable auto minor version upgrade**, a maintenance window outside business hours.
  - **Deletion protection: ticked.**
- **Create database**. It takes about 10 minutes. When the status is **Available**, open it and copy the **Endpoint** (this is `RDS_ENDPOINT`).

- [ ] Status Available, Public access No, Encrypted Yes, Backup retention 7 days, Deletion protection Enabled.
- [ ] Parameter group `rentos-mysql84` shows **in-sync** (if it says "pending-reboot", reboot the instance once).
- [ ] You have the endpoint name written down (not an IP address: the app checks the certificate against the name).

The database and its application user are created from the server in section 7.4, after EC2 exists.

---

## 4. S3 buckets

Create two buckets, both in `ap-south-1`.

For **each** bucket (S3 > **Create bucket**):

1. Bucket name: `crawlup-staging-screenshots` / `crawlup-staging-backups`.
2. Object Ownership: **ACLs disabled (bucket owner enforced)**.
3. **Block all public access: ticked (all four boxes).**
4. Bucket versioning: screenshots **Disable**, backups **Enable**.
5. Default encryption: **SSE-S3** (Amazon S3 managed keys), bucket key enabled.
6. **Create bucket**.

### 4.1 Lifecycle for screenshots

Bucket `crawlup-staging-screenshots` > **Management** > **Create lifecycle rule**:

- Name `expire-90-days`. Scope: **Limit the scope using filters**, prefix `pay/`.
- Actions: **Expire current versions of objects** after **90** days, and **Delete expired object delete markers or incomplete multipart uploads** > incomplete multipart uploads after **1** day.

This is the hard ceiling. The app deletes sooner by itself: the job `screenshot_cleanup` removes a file 90 days after the claim is approved and 30 days after it is rejected. S3 counts its 90 days from the upload, so a claim that waited a long time before approval can lose its picture a little earlier than the app would have. The payment record is never affected, only the picture.

### 4.2 Lifecycle for backups (optional but sensible)

Bucket `crawlup-staging-backups` > **Management** > rule `expire-old-dumps`, prefix `dumps/`: expire current versions after **365** days and permanently delete **noncurrent** versions after **30** days.

### 4.3 Bucket policy: refuse any request that is not TLS

For **each** bucket: **Permissions** > **Bucket policy** > **Edit**, paste (change the bucket name in both lines):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyInsecureTransport",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": [
        "arn:aws:s3:::crawlup-staging-screenshots",
        "arn:aws:s3:::crawlup-staging-screenshots/*"
      ],
      "Condition": { "Bool": { "aws:SecureTransport": "false" } }
    }
  ]
}
```

- [ ] Both buckets: Block public access shows **On** for all four, default encryption **SSE-S3**, bucket policy saved.
- [ ] Screenshots bucket has the 90 day lifecycle rule on prefix `pay/`.

---

## 5. IAM: the instance role (no access keys, ever)

1. IAM > **Policies** > **Create policy** > **JSON**, name `rentos-ec2-s3-access`. Paste (change the bucket names if you changed them):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ScreenshotObjects",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::crawlup-staging-screenshots/pay/*"
    },
    {
      "Sid": "ScreenshotBucketList",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::crawlup-staging-screenshots"
    },
    {
      "Sid": "BackupObjects",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject"],
      "Resource": "arn:aws:s3:::crawlup-staging-backups/dumps/*"
    },
    {
      "Sid": "BackupBucketList",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::crawlup-staging-backups"
    }
  ]
}
```

Why `ListBucket` is there: without it S3 answers "access denied" (403) instead of "not found" (404) for a file that is not there, and the app would show an error for a screenshot the cleanup already removed. The screenshots bucket only holds random names, so listing it reveals nothing. There is no `s3:*`, no delete on backups, no other bucket, and no other AWS service.

2. IAM > **Roles** > **Create role** > Trusted entity **AWS service**, use case **EC2**. Attach the policy `rentos-ec2-s3-access`. Name `rentos-ec2-role`. (If you will use Session Manager instead of SSH, also attach the AWS managed policy **AmazonSSMManagedInstanceCore**.) Creating a role for EC2 in the console also creates an **instance profile** with the same name.

- [ ] Role `rentos-ec2-role` has exactly one custom policy (and optionally AmazonSSMManagedInstanceCore).
- [ ] You did not create an IAM user access key anywhere for this app.

---

## 6. EC2 server and Elastic IP

EC2 > **Launch instance**:

- Name `rentos-staging`.
- AMI: **Ubuntu Server 24.04 LTS**, architecture **64-bit (x86)**.
- Instance type **t3.small** (2 GB memory; `npm ci` needs more than a micro has).
- Key pair: **Create new key pair**, name `rentos-staging`, type **ED25519**, format **.pem**. It downloads once. On your Mac: `mkdir -p ~/.ssh && mv ~/Downloads/rentos-staging.pem ~/.ssh/ && chmod 400 ~/.ssh/rentos-staging.pem`.
- Network settings > **Edit**: VPC `rentos-staging`, subnet a **public** subnet in `ap-south-1a`, **Auto-assign public IP: Disable** (the Elastic IP is attached next), **Select existing security group** `rentos-web-sg`.
- Storage: **20 GiB gp3**, **Encrypted: Yes**.
- Advanced details: **IAM instance profile** `rentos-ec2-role`; **Metadata version: V2 only (required)**; **Termination protection: Enable**.
- **Launch instance**.

Elastic IP: EC2 > **Elastic IPs** > **Allocate Elastic IP address** > **Allocate**. Select it > **Actions** > **Associate Elastic IP address** > your instance. This is `EIP`. (An Elastic IP that is not attached to a running instance is billed, so release it if you delete the server.)

Test from your Mac: `ssh -i ~/.ssh/rentos-staging.pem ubuntu@EIP` (answer yes to the host key question the first time).

- [ ] The instance is running, has the Elastic IP, role `rentos-ec2-role`, IMDSv2 required, termination protection on.
- [ ] `ssh` works from your IP.
- [ ] On the server `timedatectl` shows `Time zone: Etc/UTC` (Ubuntu cloud images default to UTC). If not: `sudo timedatectl set-timezone UTC`.

**Session Manager instead of SSH (optional).** Attach AmazonSSMManagedInstanceCore to the role, then you can open a shell from the console (EC2 > Connect > Session Manager) and close port 22 completely. The deploy script uses `ssh` and `scp`, so with Session Manager you would configure an SSH proxy command (see the AWS docs) or copy and run the steps by hand. Staging is simplest with SSH from your IP.

---

## 7. Prepare the server

Everything in this section runs **on the server** (`ssh -i ~/.ssh/rentos-staging.pem ubuntu@EIP`) unless it says "on your Mac".

### 7.1 Packages and Node 22

```bash
sudo apt-get update && sudo apt-get -y upgrade
sudo apt-get install -y nginx certbot curl ca-certificates gnupg mysql-client unattended-upgrades
node -v 2>/dev/null || true
```

Install Node 22 from NodeSource (**unverified**: check https://github.com/nodesource/distributions for the current instructions). Download the setup script first and look at it before running it:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
less /tmp/nodesource_setup.sh        # read it, press q
sudo -E bash /tmp/nodesource_setup.sh
sudo apt-get install -y nodejs
node -v && npm -v                    # node must print v22.x
which node                           # /usr/bin/node (the systemd units use this path)
```

Automatic security updates: `sudo dpkg-reconfigure --priority=low unattended-upgrades` (answer Yes).

### 7.2 App user and folders

```bash
sudo useradd --system --create-home --home-dir /srv/rentos --shell /usr/sbin/nologin rentos
sudo chmod 755 /srv/rentos                       # Nginx must be able to walk down to /srv/rentos/current/web
sudo install -d -m 755 -o rentos -g rentos /srv/rentos/releases
sudo install -d -m 750 -o root   -g rentos /etc/rentos
sudo install -d -m 755 /var/www/certbot          # for certificate renewal (webroot)
```

(Only if you use `STORAGE_DRIVER=local` instead of S3: `sudo install -d -m 700 -o rentos -g rentos /var/lib/rentos`.)

### 7.3 Settings file and the RDS CA bundle

Download the RDS certificate bundle (a public file that lets the app verify it is really talking to your RDS; do not commit it) (**unverified URL**, from the AWS RDS SSL documentation):

```bash
sudo curl -fsSL -o /etc/rentos/rds-global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
sudo chmod 644 /etc/rentos/rds-global-bundle.pem
grep -c 'BEGIN CERTIFICATE' /etc/rentos/rds-global-bundle.pem      # prints a number above 1
```

Upload the kit from **your Mac**, in the repo root (it contains no secrets):

```bash
scp -i ~/.ssh/rentos-staging.pem -r deploy/aws ubuntu@EIP:~/aws-kit
```

Install the units, the CLI helper and the Nginx pieces on the server:

```bash
cd ~/aws-kit
sudo install -m 755 bin/rentos-cli /usr/local/bin/rentos-cli
sudo install -m 644 systemd/rentos-api.service 'systemd/rentos-job@.service' systemd/rentos-rent_generation.timer systemd/rentos-otp_cleanup.timer systemd/rentos-screenshot_cleanup.timer systemd/rentos-rent_reminders.timer /etc/systemd/system/
sudo install -m 644 nginx/conf.d/rentos-http.conf /etc/nginx/conf.d/
sudo install -m 644 nginx/snippets/rentos-tls.conf nginx/snippets/rentos-hsts.conf nginx/snippets/rentos-headers-app.conf nginx/snippets/rentos-headers-api.conf nginx/snippets/rentos-api-proxy.conf /etc/nginx/snippets/
sudo install -d /etc/letsencrypt/renewal-hooks/deploy
sudo install -m 755 certbot/reload-nginx.sh /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
sudo systemctl daemon-reload
```

Create the settings file. It starts empty, mode 600, owned by `rentos`:

```bash
sudo install -m 600 -o rentos -g rentos /dev/null /etc/rentos/backend.env
sudo nano /etc/rentos/backend.env      # paste the content of ~/aws-kit/backend.env.example, then fill in the blanks
```

Fill in `DB_HOST` (the RDS endpoint name), `DB_PASSWORD` (made in 7.4), `S3_BUCKET`, and `JWT_SECRET`. Make the secrets on the server so they never travel:

```bash
openssl rand -hex 48     # JWT_SECRET: paste it into the file
openssl rand -hex 16     # a database password for the app user (letters and digits only)
```

Two keys are mandatory and must be made **once, on the server**, never copied from this document or from any example:

```bash
openssl rand -hex 32     # APP_ENCRYPTION_KEY: 64 hex characters, encrypts the settings vault (Platform > Settings)
openssl rand -hex 32     # OTP_PEPPER: mixed into the stored hash of every sign in code
```

- `APP_ENCRYPTION_KEY`: **the app will not start in production without it.** It encrypts the WhatsApp token, SMTP password, Sentry DSN and every other vault setting. **If you lose it, every stored setting becomes unreadable** and has to be typed in again, so copy it into a password manager or AWS Secrets Manager the day you create it. Never change it on a running system.
- `OTP_PEPPER`: without it the app derives one from `JWT_SECRET`, which works but ties the two together. Set it and back it up too.

**Lightsail managed MySQL 8.4 (Mumbai) instead of RDS:** the database reached over TLS with `caching_sha2_password` (the MySQL 8.4 default, mysql2 supports it). In `backend.env` set `DB_HOST` to the endpoint **name** from the Lightsail Connect tab and `DB_SSL=true`, then either:

- verified (recommended): download the CA certificate from the Lightsail database page to `/etc/rentos/` and set `DB_SSL_CA=/etc/rentos/<that file>` (replaces `rds-global-bundle.pem` in the steps above), or
- quick start: `DB_SSL_REJECT_UNAUTHORIZED=false` with no `DB_SSL_CA`. The connection is encrypted but the server is not verified. Move to the verified option as soon as the CA file is on the server.

Lightsail databases are reached with the master user; create the `rentos_app` user as in 7.4 (the `REQUIRE SSL` clause works the same). Migrations run on MySQL 8.4 with strict mode and `ONLY_FULL_GROUP_BY`.

Keep the file free of quotes and `#` comments after values (systemd reads it, not a shell).

### 7.4 Create the database and the application user

The app never uses the RDS master user. From the server, connect as the master user over verified TLS. `MYSQL_HISTFILE=/dev/null` keeps what you type (including the password) out of the shell history file:

```bash
export MYSQL_HISTFILE=/dev/null
mysql -h RDS_ENDPOINT -u rentos_admin -p --ssl-mode=VERIFY_IDENTITY --ssl-ca=/etc/rentos/rds-global-bundle.pem
```

Then in the `mysql>` prompt (use the app password you made, the same one you put in `backend.env`):

```sql
CREATE DATABASE rental_saas CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'rentos_app'@'%' IDENTIFIED BY 'THE_APP_PASSWORD' REQUIRE SSL;
GRANT ALL PRIVILEGES ON rental_saas.* TO 'rentos_app'@'%';
SHOW GRANTS FOR 'rentos_app'@'%';
EXIT;
```

`ALL PRIVILEGES` is on this one database only (migrations need to create tables). The user cannot touch any other database and cannot connect without TLS.

- [ ] `node -v` is v22.x and `which node` is `/usr/bin/node`.
- [ ] User `rentos` exists with no login shell; `/etc/rentos` is mode 750 `root:rentos`; `backend.env` is mode 600.
- [ ] The RDS bundle is in `/etc/rentos/` and `grep -c` counts more than 1 certificate.
- [ ] The master user connected with `VERIFY_IDENTITY` (this proves the name and the certificate match).
- [ ] `backend.env` has no empty required value (the app will tell you which, by name, on first start).

### 7.5 Check the S3 role works (before deploying)

`awscli` is not needed by the app. To test the role once, install it temporarily (**unverified**): `sudo snap install aws-cli --classic`, then:

```bash
aws sts get-caller-identity                                    # shows the role, not a user
echo test > /tmp/t.txt
aws s3 cp /tmp/t.txt s3://crawlup-staging-screenshots/pay/_probe.txt --sse AES256
aws s3api head-object --bucket crawlup-staging-screenshots --key pay/does-not-exist   # must say 404 "Not Found", NOT 403
aws s3 rm s3://crawlup-staging-screenshots/pay/_probe.txt
aws s3 ls s3://crawlup-staging-backups/                        # allowed (list)
aws s3 cp /tmp/t.txt s3://crawlup-staging-screenshots/other/x.txt   # must be DENIED (outside pay/)
```

If the `head-object` for a missing key says 403 instead of 404, the `ScreenshotBucketList` statement is missing or wrong.

---

### 7.6 Lead alert email and rent reminders (settings in Platform > Settings)

No server file changes. Sign in to the platform console, Settings:

- **Email / SMTP**: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, and optionally `LEAD_ALERT_TO` (who gets the lead email; empty means `SMTP_FROM`). When a lead arrives from the company site an email is sent in the background. Without SMTP settings nothing is sent and an info line `email.lead_alert_skipped` is written to the system log. A mail failure never stops a lead from being saved.
- **WhatsApp**: access token, phone number id and the approved `rent_reminder_upi` template. The Rent screen "Remind" button and the daily `rent_reminders` job both use them.

---

## 8. DNS

At your DNS provider create two **A** records, TTL 300:

| Name | Type | Value |
| --- | --- | --- |
| `app` | A | `EIP` |
| `api` | A | `EIP` |

Do **not** create or change the `crawlup.in` apex or `www` record: the company site (Brick L1) owns those. In Route 53 the same two records go in the hosted zone for `crawlup.in`.

Check (on your Mac): `dig +short app.crawlup.in` and `dig +short api.crawlup.in` both print the Elastic IP. Wait for this before section 9.

- [ ] Both names resolve to the Elastic IP.

---

## 9. Nginx and the HTTPS certificate

Run on the server. First a plain HTTP site, only so Let's Encrypt can prove the names are yours:

```bash
sudo rm -f /etc/nginx/sites-enabled/default
sudo install -m 644 ~/aws-kit/nginx/sites-available/00-rentos-bootstrap.conf /etc/nginx/sites-available/
sudo ln -sf /etc/nginx/sites-available/00-rentos-bootstrap.conf /etc/nginx/sites-enabled/00-rentos-bootstrap.conf
sudo nginx -t && sudo systemctl reload nginx
curl -s -H 'Host: app.crawlup.in' http://127.0.0.1/        # prints: rentos bootstrap
```

Ask for one certificate that covers both names (`YOUR_EMAIL` gets expiry warnings):

```bash
sudo certbot certonly --webroot -w /var/www/certbot --cert-name crawlup-staging \
  -d app.crawlup.in -d api.crawlup.in --email YOUR_EMAIL --agree-tos --no-eff-email
```

It writes the certificate under `/etc/letsencrypt/live/crawlup-staging/` (the path `rentos-tls.conf` already uses). Now switch to the real sites:

```bash
sudo install -m 644 ~/aws-kit/nginx/sites-available/app.crawlup.in.conf ~/aws-kit/nginx/sites-available/api.crawlup.in.conf /etc/nginx/sites-available/
sudo rm /etc/nginx/sites-enabled/00-rentos-bootstrap.conf
sudo ln -sf /etc/nginx/sites-available/app.crawlup.in.conf /etc/nginx/sites-enabled/app.crawlup.in.conf
sudo ln -sf /etc/nginx/sites-available/api.crawlup.in.conf /etc/nginx/sites-enabled/api.crawlup.in.conf
sudo nginx -t && sudo systemctl reload nginx
sudo certbot renew --dry-run                 # must say the simulated renewal succeeded
systemctl list-timers | grep certbot         # a certbot timer is scheduled (Ubuntu installs it with the package)
```

Until the first deploy the app answers 404 and the API answers 502. That is expected.

What these files do (all tested on nginx 1.24.0): HTTP redirects to HTTPS (the renewal path stays on HTTP); `nosniff`, `Referrer-Policy`, `frame-ancestors 'none'` and `X-Frame-Options` on every response; the pay page `/pay/<token>` gets `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex`; hashed files under `/assets/` are cached for a year, `index.html`, `sw.js`, `offline.html` and the manifest are `no-cache`; any other path is the single page app; dot files (the build's `.htaccess`) are never served; gzip; `client_max_body_size` 6 MB on the API (screenshots are limited to 5 MB by the API); `/health` and `/health/db` are not rate limited; login routes and the public pay routes have a generous `limit_req` as an outer layer (delete the `limit_req` line in `api.crawlup.in.conf` to switch one off); a refused request gets a JSON 429. HSTS is deliberately **off** until section 13.

- [ ] `https://app.crawlup.in` and `https://api.crawlup.in` open without a certificate warning (a 404 or 502 page is fine for now).
- [ ] `sudo certbot renew --dry-run` succeeded.
- [ ] `http://app.crawlup.in/anything` redirects to `https://app.crawlup.in/anything`.

---

## 10. First deploy

On **your Mac**, in the repo root. The build bakes the API address into the app, so the address must be right:

```bash
scripts/package-release.sh --api-url https://api.crawlup.in      # writes release/rentos-<timestamp>.tar.gz and a .sha256
```

(Or put `VITE_BASE_PATH=/` and `VITE_API_BASE_URL=https://api.crawlup.in` in `release.env.local`; it is git ignored.) The script refuses a `localhost` API address, refuses a release that contains `.env`, `node_modules`, seed scripts or source maps, and refuses if the JWT secret from your local `.env` appears inside it.

The first deploy must also create the tables. Take a manual RDS snapshot first (RDS > Databases > `rentos-staging-db` > **Actions** > **Take snapshot**, name `before-first-deploy`; the database is empty but this practices the habit and the script insists), then:

```bash
scripts/deploy_aws.sh --host EIP --key ~/.ssh/rentos-staging.pem --migrate
```

(`--host` can also be `app.crawlup.in`. Type `snapshot taken` when asked, or add `--snapshot-taken`.) The script checks the package against its `.sha256`, uploads it, and on the server: unpacks it into `/srv/rentos/releases/<timestamp>`, runs `npm ci --omit=dev`, points `/srv/rentos/current` at it, runs the migrations (only because of `--migrate`), restarts `rentos-api`, and waits for `/health` and `/health/db`. If the new release is not healthy it points `current` back to the previous one and restarts. It keeps the newest 5 releases.

Turn the API and the timers on at boot (once, on the server):

```bash
sudo systemctl enable rentos-api
sudo systemctl enable --now rentos-rent_generation.timer rentos-otp_cleanup.timer rentos-screenshot_cleanup.timer rentos-rent_reminders.timer
systemctl list-timers 'rentos-*'
```

| Job | When (UTC) | When (IST) | What |
| --- | --- | --- | --- |
| `rent_generation` | daily 18:40 | daily **00:10** | makes the month's rent charges, applies rent changes, puts advance credit against new charges |
| `rent_reminders` | daily 03:30 | daily **09:00** | WhatsApp rent reminder (template `rent_reminder_upi`) for every active tenancy with rent due today or overdue, once per tenancy per IST day. Needs the WhatsApp token and phone number id in Platform > Settings; without them it sends nothing and the log line says `skipped=not_configured`. A Meta failure is logged to the system log as `whatsapp.reminder_send_failed` and the batch carries on. `Persistent=false`: a missed run is not replayed late at night |
| `otp_cleanup` | hourly at :07 | hourly at :37 | deletes expired one time codes and old login lockout rows |
| `screenshot_cleanup` | daily 03:30 | daily 09:00 | deletes payment screenshots 90 days after approval, 30 days after rejection |
| `db_backup` | **not scheduled** | | RDS makes its own automated backups (7 days). The job needs `mysqldump` and `backup.sh`, which are not in the AWS package, and would fail on purpose |

The server clock is UTC and the timers say `UTC` in their `OnCalendar`, so nothing depends on the server time zone. Run one by hand to test: `sudo rentos-cli job otp_cleanup`, then `journalctl -u 'rentos-job@*' -n 20 --no-pager`.

If the first start fails, the reason is in `journalctl -u rentos-api -n 50 --no-pager`. A production settings problem prints a list of NAMES, never values. You can also check without starting: `sudo rentos-cli check-env` (after the first deploy there is a release to read).

- [ ] The deploy script ended with `Deployed <timestamp>` and the migrations printed `applied: 0001 ... 0011`.
- [ ] `systemctl status rentos-api` is `active (running)`; `curl -s http://127.0.0.1:4000/health/db` on the server prints `{"db":true}`.
- [ ] Four `rentos-*` timers are listed with a next run time.

---

## 11. Create the first owner and sign in (no SMS yet)

The SMS provider is not built (DLT is pending), so a one time code never reaches a phone, and in production the app **never** returns the code in the response (the app refuses to start with `ALLOW_DEV_OTP=true`). Owners are created on the server and sign in with **phone plus password**:

```bash
sudo rentos-cli create-owner
```

It asks for the account name (the PG business name), the owner name, the phone (10 digit Indian mobile), a `yes`, and the password twice (typed hidden, minimum 8 characters, never on a command line). Then in the browser: open `https://app.crawlup.in`, enter the phone, and **tap "Use password instead"**, then the password. This path was tested end to end in the simulation (create owner, sign in through Nginx with the browser origin, `me`, a protected list, wrong password gives 401).

Things to know:

- The login screen opens on **Send OTP** by default. In production that request succeeds (the app stores a code) but nothing is ever sent, so an owner who taps Send OTP waits for a code that never comes. Tell every tester to use **Use password instead**. (Making the password the default is a small screen change that was out of scope for this brick; see the open questions.)
- Forgot a password: `sudo rentos-cli reset-owner-password`.
- There is no screen or command to add staff users yet, so staging has owners only.
- The password login is limited to 20 tries per 15 minutes per address, plus a per phone lockout.

- [ ] `create-owner` printed `Created account ... Password login works now`.
- [ ] You signed in in the browser and reached the Add property screen.

---

## 12. Smoke test

On your Mac:

```bash
scripts/smoke_staging.sh --app https://app.crawlup.in --api https://api.crawlup.in
```

It checks, with `curl` only (no login, nothing is written): `/health` and `/health/db`; the home page and the login page (single page app fallback) are HTML; an API route without login is 401; an unknown pay token is 404 with `{"error":"not found"}` and a malformed one is 404; security headers present once (not doubled); the pay page is noindex and no-referrer; `sw.js`, the manifest and `offline.html` have the right type and `no-cache`; a hashed asset is `immutable`; a missing asset is a real 404 (not the app page); dot files are not served; CORS allows the app origin and refuses another; HTTP redirects to HTTPS. The last line is `passed: N   failed: 0` and the exit code is 0 when everything is fine.

Then do the same by hand in a phone browser: sign in, add a property, make a pay link for a test tenancy, open it in another browser (no login), submit a UTR with a screenshot, approve it in **Payments to verify**. After approving, look in S3: the screenshots bucket has an object under `pay/` (S3 > bucket > Objects), and its Properties show **Server-side encryption: Amazon S3 managed keys**.

- [ ] The smoke script ends with `failed: 0`.
- [ ] The manual pay link round trip worked and the screenshot is in `s3://crawlup-staging-screenshots/pay/`.

---

## 13. Turn on HSTS (only after the checks above pass)

HSTS tells browsers "only ever use HTTPS for this site" and they remember it for a year, so switch it on only once HTTPS works on both names and `certbot renew --dry-run` succeeded (section 9):

```bash
sudo install -m 644 ~/aws-kit/nginx/snippets/rentos-hsts.conf.enable /etc/nginx/snippets/rentos-hsts.conf
sudo nginx -t && sudo systemctl reload nginx
```

Then on your Mac: `scripts/smoke_staging.sh --app https://app.crawlup.in --api https://api.crawlup.in --expect-hsts`. It is `max-age=31536000` with no `includeSubDomains` and no preload, so it does not reach the company site. To turn it off again: put the original comment-only `rentos-hsts.conf` back (browsers keep what they already learned until it expires).

- [ ] Smoke test with `--expect-hsts` passes.

---

## 14. Compatibility with RDS (what was checked)

The full automated suite (422 tests at the end of this brick) was run against a **MySQL 8.4.13** server on a Mac next to the development **MySQL 9.4.0**, with the RDS default `sql_mode` set explicitly. Result: **all pass on both** (see the report of this brick for the counts). No SQL difference was found. Specific points:

- `sql_mode`: dev 9.4.0 and RDS 8.4 defaults are the same string: `ONLY_FULL_GROUP_BY, STRICT_TRANS_TABLES, NO_ZERO_IN_DATE, NO_ZERO_DATE, ERROR_FOR_DIVISION_BY_ZERO, NO_ENGINE_SUBSTITUTION`.
- `lower_case_table_names`: both Mac servers use `2` (case insensitive) because macOS does. **RDS on Linux uses `0` (case sensitive).** A Mac cannot test that, so `backend/tests/linux_case.test.js` reads every SQL string and every migration and fails when a table name differs in case from the one created, and checks every relative `require` against the real file name case (Ubuntu file names are case sensitive too). It passes. The database name `rental_saas` is lower case.
- Character set: the migrations name `utf8mb4` and `utf8mb4_unicode_ci` on every table and on the database creation, so the server default does not matter.
- Time: every connection runs `SET time_zone = '+00:00'`; dates are text `YYYY-MM-DD` in IST by app code.
- No triggers, stored routines or `DEFINER` in any migration, so RDS's binary logging rule for functions does not apply. `GET_LOCK` (used by the jobs) needs no privilege.
- TLS: with `require_secure_transport=ON` and a server certificate from a private CA, the pool and `migrate.js` connect with `DB_SSL=true` and `DB_SSL_CA`; they fail with a wrong CA, with no CA, and (since the name check was added) with a certificate that does not carry the host name. TLS 1.3 was negotiated.
- Authentication: RDS MySQL 8.4 users use `caching_sha2_password`; `mysql2` supports it over TLS.

---

## 15. Day to day

### Deploy a new version

On your Mac: `scripts/package-release.sh --api-url https://api.crawlup.in`, then `scripts/deploy_aws.sh --host EIP --key ~/.ssh/rentos-staging.pem`. Add `--migrate` only when the release has new files in `database/migrations/`. With `--migrate` the script prints a reminder and asks you to confirm an RDS snapshot first: take it (RDS > Databases > your database > **Actions** > **Take snapshot**, name it `before-<release>`), wait until it is **Available**, then confirm. Migrations only go forward.

Then `scripts/smoke_staging.sh --app https://app.crawlup.in --api https://api.crawlup.in --expect-hsts`.

### Roll back the code

```bash
scripts/rollback_aws.sh --host EIP --key ~/.ssh/rentos-staging.pem            # the previous release
scripts/rollback_aws.sh --host EIP --key ~/.ssh/rentos-staging.pem --status   # list releases, show the current one
scripts/rollback_aws.sh --host EIP --key ~/.ssh/rentos-staging.pem --to 20261124T101500Z
```

It switches `/srv/rentos/current`, restarts the API and waits for `/health`. **It does not undo database migrations.** If a migration must be undone, restore the snapshot below.

### Restore from an RDS snapshot

Restoring always creates a **new** database instance; it never overwrites the old one.

1. RDS > **Snapshots** > **Manual** (or **System** for the automated ones) > select the snapshot > **Actions** > **Restore snapshot**.
2. DB instance identifier `rentos-staging-db-restored`. Set the same things again, because a restore does not remember them: VPC `rentos-staging`, DB subnet group `rentos-staging-db-subnets`, **Public access No**, security group **`rentos-db-sg`**, parameter group **`rentos-mysql84`**, deletion protection on. **Restore DB instance**. Wait until Available. (For "a minute before the mistake" use **Actions > Restore to point in time** on the running instance instead, within the 7 day window.)
3. Point the app at it. Easiest: edit `/etc/rentos/backend.env` on the server, change `DB_HOST` to the new endpoint, then `sudo systemctl restart rentos-api`.
   Alternative that keeps the old name: rename the old instance to `rentos-staging-db-old`, then rename the restored one to `rentos-staging-db` (each rename takes a few minutes and changes the endpoint name; no setting change then).
4. Run the smoke test. Anything written after the snapshot is lost; payments recorded in that window have to be entered again.
5. When you are sure, delete the old instance (turn off its deletion protection first, and take a final snapshot when asked).

### Logs

- API: `journalctl -u rentos-api -f` (live), `journalctl -u rentos-api --since '1 hour ago' --no-pager`. Jobs: `journalctl -u 'rentos-job@*' -n 50 --no-pager`. Nginx: `/var/log/nginx/access.log` and `error.log`.
- No log file of the app is written, so there is no separate logrotate file to add: the app logs to the journal, and Ubuntu's Nginx package already installs a daily rotation for the Nginx logs. Keep the journal from growing without bound: `sudo mkdir -p /etc/systemd/journald.conf.d && printf '[Journal]\nSystemMaxUse=500M\nStorage=persistent\n' | sudo tee /etc/systemd/journald.conf.d/rentos.conf && sudo systemctl restart systemd-journald`.
- Request logs are not written in production (only the dev logger exists); Nginx's access log is the request log.

### Other commands (on the server)

`sudo rentos-cli migrate`, `create-owner`, `reset-owner-password`, `job <name>`, `check-env`. `sudo systemctl restart rentos-api`. `sudo nginx -t && sudo systemctl reload nginx`.

---

## 16. Alarms and an uptime check

### 16.1 A topic that emails you

SNS > **Topics** > **Create topic** > Standard, name `rentos-alerts` (region ap-south-1) > **Create subscription**: protocol **Email**, your address. Open the confirmation mail and confirm. Billing alarms must live in **us-east-1 (N. Virginia)**, so repeat this once in that region with the same name; use that topic for the billing alarm and the uptime check.

### 16.2 Billing alarm

1. Billing console > **Billing preferences** > tick **Receive CloudWatch billing alerts** > Save. (Needs the root user or an IAM user allowed to see billing.)
2. Switch the console region to **N. Virginia**. CloudWatch > **Alarms** > **Create alarm** > **Select metric** > **Billing** > **Total Estimated Charge** > `USD` > Select. Statistic **Maximum**, period **6 hours**, condition **Greater than** `50` (US dollars; pick something above your normal bill). Notification: in alarm > the us-east-1 `rentos-alerts` topic. Name `rentos-billing-over-50`.

(A simpler alternative that needs no region switch: Billing > **Budgets** > **Create budget** > Cost budget, monthly, a fixed amount, alert at 80 percent and 100 percent to your email.)

### 16.3 Server and database alarms (region ap-south-1)

CloudWatch > Alarms > Create alarm > Select metric, one alarm each, all notifying the `rentos-alerts` topic:

| Alarm name | Namespace > metric | Dimension | Condition |
| --- | --- | --- | --- |
| `rentos-ec2-status-check` | EC2 > Per-Instance Metrics > `StatusCheckFailed` | your instance | Maximum >= 1 for 2 of 2 datapoints, period 1 minute |
| `rentos-ec2-cpu` | EC2 > `CPUUtilization` | your instance | Average > 80 for 3 of 3 datapoints, period 5 minutes |
| `rentos-rds-cpu` | RDS > Per-Database Metrics > `CPUUtilization` | `rentos-staging-db` | Average > 80 for 3 of 3, period 5 minutes |
| `rentos-rds-storage` | RDS > `FreeStorageSpace` | `rentos-staging-db` | Minimum < 5368709120 (5 GiB, in bytes) for 1 of 1, period 5 minutes |
| `rentos-rds-memory` | RDS > `FreeableMemory` | `rentos-staging-db` | Minimum < 100000000 (100 MB) for 3 of 3, period 5 minutes |

### 16.4 Uptime check on /health

Route 53 > **Health checks** > **Create health check** (this service is global; its alarm metrics appear in **us-east-1**):

- Name `rentos-api-health`. What to monitor: **Endpoint**. Specify endpoint by **Domain name**. Protocol **HTTPS**, domain name `api.crawlup.in`, port 443, path `/health`.
- Advanced: request interval **30 seconds**, failure threshold **3**, **String matching** on, search string `"status":"ok"`.
- Next: **Create alarm** = Yes, send to the us-east-1 `rentos-alerts` topic.

(A free outside alternative is any uptime service that can request `https://api.crawlup.in/health` every minute and look for `"status":"ok"`. Nothing sensitive is on that URL.)

- [ ] Billing alarm exists in us-east-1 and the email subscription is **Confirmed**.
- [ ] Five CloudWatch alarms exist and show **OK** (not "Insufficient data" for long).
- [ ] The Route 53 health check shows **Healthy**, and its alarm exists.

---

## 17. What could not be verified without AWS

Everything on this list is written from documentation or from the behaviour of the real software on a Mac. Confirm each on the first run and correct this file.

- [ ] Console screens, button names and defaults for VPC, RDS, S3, IAM, EC2, SNS, CloudWatch, Route 53, Billing change from time to time. Menu paths here are the best current guess.
- [ ] RDS offers MySQL **8.4.x** in ap-south-1, a parameter group family `mysql8.4`, and a `require_secure_transport` parameter you can set to `1`.
- [ ] The RDS CA bundle URL `https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem` works, and the certificate RDS presents carries the endpoint name (the app now compares the name).
- [ ] The Ubuntu 24.04 package names (`nginx`, `certbot`, `mysql-client`, `unattended-upgrades`) and that the apt `nginx` is 1.24.x (the config was tested on exactly 1.24.0; `listen 443 ssl http2;` is the syntax for that version).
- [ ] The NodeSource setup script for Node 22 and that it installs to `/usr/bin/node`.
- [ ] systemd: the unit files and `OnCalendar=... UTC` timers were written to the documented syntax and were **not** run through `systemd-analyze verify` (not available on a Mac). After copying them, run `sudo systemd-analyze verify /etc/systemd/system/rentos-api.service /etc/systemd/system/rentos-*.timer` and `systemd-analyze calendar '*-*-* 18:40:00 UTC'`.
- [ ] The hardening options in `rentos-api.service` do not stop Node on this kernel (if the service will not start and the journal shows a permission or seccomp error, remove options one at a time, starting with `SystemCallFilter` if you add it, `RestrictNamespaces` and `ProtectSystem`). `MemoryDenyWriteExecute` is intentionally absent because V8 needs it.
- [ ] `systemd-run` as used by `rentos-cli` (an interactive `--pty` run as user `rentos` with `EnvironmentFile`). The script itself was syntax and ShellCheck checked only.
- [ ] The real S3 calls: `PutObject` with `ServerSideEncryption: AES256`, `GetObject`, `HeadObject`, `DeleteObject` through the AWS SDK default credential chain on EC2 (the driver was tested on a fake client, with the real SDK command classes checked for their inputs). Section 7.5 tests the role.
- [ ] The IAM policy: that the `ListBucket` statement turns a missing object into a 404 (section 7.5 step with `head-object`).
- [ ] Let's Encrypt issuing for both names, and the renewal hook running on a real renewal.
- [ ] Route 53 health check options, CloudWatch alarm menu paths.
- [ ] `scripts/deploy_aws.sh` and `scripts/rollback_aws.sh` over real `ssh` and `scp` (dry run output and the server side script on a simulated server were checked, including migration failure, unhealthy release and rollback, but not real `sudo`, `systemctl`, `chown` or `npm ci` as user `rentos`).
- [ ] Memory: that `npm ci --omit=dev` and the API fit in 2 GB on a t3.small.

---

## 18. Not covered yet

- **SMS** (one time codes). DLT registration is pending, so there is no provider. Owners sign in with a password.
- **Email** sending (receipts, alerts to tenants).
- **WhatsApp** automation (Brick P2). Today the owner shares text with a link by hand.
- **Error tracking** (Sentry). Errors go to the journal only.
- **More than one server.** The rate limiter and the "is this user still active" cache live in the Node process's memory, so a second instance (or a load balancer) would give each its own counters and a delay in seeing a disabled user. Needs a shared store (Redis) first.
- **CloudFront** (a CDN) and **WAF** (a web application firewall). Nginx limits are the only outer layer.
- **High availability.** One instance, one database in one zone. A failed server is a few minutes of downtime to replace; RDS Multi-AZ is a checkbox when it is worth the money.
- **Infrastructure as code** (Terraform or CloudFormation). Everything here is clicked by hand.
- **Staff users** cannot be created yet (no screen and no command).
- **Backups to S3.** The backups bucket exists for manual logical dumps; no job writes to it (the `db_backup` job is for the old host and is not scheduled on AWS).
- **A staging copy of the company site** (Brick L1) on `crawlup.in`.

---

## 19. Trouble shooting

| You see | Check |
| --- | --- |
| `502 Bad Gateway` from the API name | `systemctl status rentos-api`, then `journalctl -u rentos-api -n 50`. A bad setting prints a list of variable NAMES. |
| The service restarts and stops ("start request repeated too quickly") | A settings error. Fix `backend.env`, then `sudo systemctl reset-failed rentos-api && sudo systemctl start rentos-api`. |
| `HANDSHAKE_SSL_ERROR` or a certificate name error to the database | `DB_SSL_CA` must be the RDS bundle and `DB_HOST` must be the endpoint **name** exactly as RDS shows it. |
| `ER_SECURE_TRANSPORT_REQUIRED` | `DB_SSL=true` is missing in `backend.env`. |
| `ETIMEDOUT` to the database | `rentos-db-sg` must allow 3306 from `rentos-web-sg`; the instance must be in that VPC. |
| Screenshot upload gives 503 | The storage settings are not complete (production refuses to start without them, so check the environment), or the instance role cannot write to `pay/`. |
| Screenshot upload gives 500 | `journalctl -u rentos-api`; usually the role policy (section 5) or a wrong bucket or region name. |
| `413` on upload | The file is over 5 MB (the API) or the request body over 6 MB (Nginx). |
| `429` | A rate limit (Nginx or the app). Wait, or loosen the limit. |
| Owner taps Send OTP and nothing arrives | Expected: no SMS provider. Use **Use password instead**. |
| `ALLOW_DEV_OTP: must not be true in production` | Remove it from `backend.env`, and make sure no stray `.env` file sits in the backend folder (the app reads one if it exists). |

---

## 20. The self hosted OCR service (Brick OCR1, not deployed yet)

Nothing here has been run on AWS. The OCR service reads payment screenshots, ID cards, bills and agreements on the same server as the API. It costs nothing per call and is optional: when it is down, the app answers `ocr_available: false` and people type the values.

**Size.** PaddleOCR on a CPU needs about 1.5 GB of RAM while it reads. Run it on a 2 GB instance with a few GB of swap, or give the box 4 GB. Reading one picture takes a few seconds.

**Install (on the EC2 instance, as the app user).**

```sh
cd /srv/rentos/ocr-service
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
```

**Settings.** One secret shared by both sides. Put it in `/etc/rentos/ocr.env` (mode 600, owner root) and in `backend.env`:

```
# ocr.env
OCR_INTERNAL_KEY=<64 random characters>

# backend.env
OCR_SERVICE_URL=http://127.0.0.1:8001
OCR_INTERNAL_KEY=<the same value>
```

**systemd unit** `/etc/systemd/system/rentos-ocr.service`:

```
[Unit]
Description=Rental app OCR service
After=network.target
Before=rentos-api.service

[Service]
User=rentos
WorkingDirectory=/srv/rentos/ocr-service
EnvironmentFile=/etc/rentos/ocr.env
ExecStart=/srv/rentos/ocr-service/.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8001 --workers 1
MemoryMax=2G
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

Add `After=rentos-ocr.service` to `rentos-api.service` so it starts after the OCR service. The API still starts and works if OCR is not running. The service binds to 127.0.0.1 only: no security group rule and no Nginx location is added for port 8001.

**Check.** `curl http://127.0.0.1:8001/health` shows the engine. In the app, Integrations shows Upload photo or PDF as **On** once `/health` answers. `journalctl -u rentos-ocr` shows the route, size and time of each read, never any text.

**Privacy.** The service writes nothing to disk and masks Aadhaar, PAN and licence numbers to the last 4 before it answers. The API masks again before it saves or logs anything.
