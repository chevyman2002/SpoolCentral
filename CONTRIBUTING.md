# Contributing to SpoolCentral

Thank you for your interest in improving SpoolCentral! Bug reports, feature ideas, hardware notes, and pull requests are all welcome.

## Development Workflow

1. Fork the repository and create a feature branch from `main`:
   ```bash
   git checkout -b feat/my-improvement
   ```
2. Copy `.env.example` to `.env` and point it at a local MariaDB instance.
3. Install dependencies and run the test suite:
   ```bash
   npm install
   npm test
   ```
4. Keep database migrations additive and idempotent (`src/migrate.js`) — never drop existing spool metadata columns.
5. Open a Pull Request describing what changed and how you tested it.

## Contributor License Agreement

SpoolCentral is published under the **PolyForm Noncommercial License 1.0.0**, while the repository owner reserves the right to package and distribute SpoolCentral commercially (including with official SpoolCentral hardware).

By submitting a pull request, patch, or other contribution to this repository, you confirm that you have the right to submit it and grant the repository owner a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, modify, distribute, and sublicense your contribution under both the repository's license and any commercial or dual-licensing terms for SpoolCentral software and hardware.
