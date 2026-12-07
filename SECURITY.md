# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for suspected security vulnerabilities.

Instead, use GitHub's **Private Vulnerability Reporting** feature on this repository:
1. Go to the **Security** tab of `chevyman2002/SpoolCentral`.
2. Click **Advisories** → **Report a vulnerability**.
3. Include steps to reproduce, affected component (Node.js server, web UI, or ESP32-C3 firmware), and any suggested fix.

## Deployment Security Notes

- SpoolCentral is designed for **private local LAN** deployments (behind your home/shop router and WPA2/WPA3 Wi-Fi).
- Never expose port `3000` directly to the public internet without placing it behind an authenticated HTTPS reverse proxy or VPN (such as Tailscale or Cloudflare Access).
- **Encrypt `.env` Credentials (Windows DPAPI):** Run `npm run secrets:encrypt` after configuring `.env`. Sensitive keys (`DB_PASSWORD`, `SQUARE_ACCESS_TOKEN`, `GITHUB_TOKEN`, `NODE_API_KEY`, `SPOOLCENTRAL_API_KEY`) are encrypted in place with Windows DPAPI (`LocalMachine` scope, machine-bound) and `.env` NTFS ACLs are tightened to `SYSTEM`, `Administrators`, and the current user.
- **Least-Privilege Database User:** Create a dedicated MariaDB user scoped only to `spoolcentral_db.*` instead of running as `root`:
  ```sql
  CREATE USER 'spoolcentral'@'127.0.0.1' IDENTIFIED BY 'strong-random-password';
  GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON spoolcentral_db.* TO 'spoolcentral'@'127.0.0.1';
  FLUSH PRIVILEGES;
  ```
- **Optional API Keys:** Set `SPOOLCENTRAL_API_KEY` and/or `NODE_API_KEY` in `.env` if running on a shared or semi-trusted network.
- **Built-In Defenses:** SpoolCentral sends hardened HTTP security headers, disables `X-Powered-By`, redacts credentials/tokens from rotating request logs, validates webhook URLs and printer ping targets against SSRF/injection, and rate-limits administrative endpoints.
- Keep your `.env` file out of version control.
