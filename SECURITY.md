# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for suspected security vulnerabilities.

Instead, use GitHub's **Private Vulnerability Reporting** feature on this repository:
1. Go to the **Security** tab of `chevyman2002/SpoolSync`.
2. Click **Advisories** → **Report a vulnerability**.
3. Include steps to reproduce, affected component (Node.js server, web UI, or ESP32-C3 firmware), and any suggested fix.

## Deployment Security Notes

- SpoolSync is designed for **private local LAN** deployments (behind your home/shop router and WPA2/WPA3 Wi-Fi).
- Never expose port `3000` directly to the public internet without placing it behind an authenticated HTTPS reverse proxy or VPN (such as Tailscale or Cloudflare Access).
- Keep your `.env` file (MariaDB password, optional Square POS token, and optional GitHub token) out of version control.
