Archived. This is the earlier EC2 plus systemd plus S3 design (app.crawlup.in, /srv/rentos, rentos-cli). The live target is now a single
Lightsail instance with PM2 and nginx: see docs/DEPLOY_AWS.md and deploy/aws/README.md. scripts/deploy_aws.sh, rollback_aws.sh and
smoke_staging.sh still point at this old layout and are not used by the new runbook.
