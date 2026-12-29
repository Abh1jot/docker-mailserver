# A Mail Server in a Container

[documentation::web]: https://docker-mailserver.github.io/docker-mailserver/latest/

## :sparkles: Custom Admin Dashboard (This Fork)

This fork adds a lightweight companion Admin UI under [`admin-ui/`](./admin-ui/README.md) while keeping upstream `docker-mailserver` files untouched for easy updates:

- **Overview & Monitoring:** Container health, daemon status grid, TLS expiry, daily traffic counters, queue count, Fail2ban bans, and volume usage.
- **Read & Reply Mail:** Full split-pane Maildir reader (`INBOX`, `Sent`, `Junk`, `Trash`) + unified **All Sent Archive** (via Postfix `sender_bcc_maps`), sandboxed HTML preview, attachments, and threaded **Reply** composer (DKIM-signed by Rspamd via internal relay).
- **Support Mailboxes & Guaranteed Notifications:** Mark any mailbox as Support with persistent SQLite tracking and exponential-backoff retries (Discord, Telegram, Email Alert, Custom JSON Webhook, and Browser Desktop Alerts) so notifications are never skipped.
- **Sent Mail Logs & Rate Limits:** Queue-ID-correlated outbound delivery logs per mailbox, plus live Postfix rate/concurrency/size limit controls with Gmail-friendly presets.
- **Mail Queue & Spam Check:** One-click **Send All Queued Now** / per-message **Retry**, and a **0–100 Deliverability & Spam Risk Audit** (`A`/`PTR`, `MX`, `SPF`, `DKIM`, `DMARC`, `TLS`, `STARTTLS`, public RBLs, bounce rate) with copyable fix steps.
- **Management:** Mailboxes & quotas, virtual aliases, DNS/DKIM key generation, Fail2ban ban/unban management, and filterable `mail.log` / `rspamd.log` viewer.

See [`admin-ui/README.md`](./admin-ui/README.md) for setup, environment variables, security model, and deployment instructions.

## :page_with_curl: About

`docker-mailserver` is a production-ready fullstack but simple containerized mail server
that uses only configuration files, no SQL database. This approach makes `docker-mailserver`
easy to deploy and maintain.

**You can find [our documentation][documentation::web] on GitHub Pages!** Make sure to
select the correct version.

## :link: Links to Useful Resources

1. [An Introduction to Mail Servers](https://docker-mailserver.github.io/docker-mailserver/latest/introduction/)
2. [FAQ](https://docker-mailserver.github.io/docker-mailserver/latest/faq/)
3. [Usage](https://docker-mailserver.github.io/docker-mailserver/latest/usage/)
4. [Configuration](https://docker-mailserver.github.io/docker-mailserver/latest/config/environment/)
5. [Release Notes](./CHANGELOG.md)

## :package: Included Services

- [Postfix](http://www.postfix.org)
- [Dovecot](https://www.dovecot.org) with IMAP, SASL, POP3, LDAP, [Sieve](https://docker-mailserver.github.io/docker-mailserver/latest/config/advanced/mail-sieve) and [quotas](https://docker-mailserver.github.io/docker-mailserver/latest/config/account-management/overview/#quotas)
- [Rspamd](https://rspamd.com/)
- [Flexible certificate support](https://docker-mailserver.github.io/docker-mailserver/latest/config/environment/#dms_ssl_type)
- [Amavis](https://www.amavis.org/)
- [SpamAssassin](http://spamassassin.apache.org/)
- [ClamAV](https://www.clamav.net/) with automatic updates
- [OpenDKIM](https://github.com/trusteddomainproject/OpenDKIM) & [OpenDMARC](https://github.com/trusteddomainproject/OpenDMARC)
- [Fail2ban](https://www.fail2ban.org/)
- [Fetchmail](http://www.fetchmail.info/fetchmail-man.html)
- [Getmail6](https://getmail6.org/documentation.html)
- [Postscreen](http://www.postfix.org/POSTSCREEN_README.html)
- [Postgrey](https://postgrey.schweikert.ch/)
- A [setup script](https://docker-mailserver.github.io/docker-mailserver/latest/config/setup.sh) for easy configuration and maintenance
