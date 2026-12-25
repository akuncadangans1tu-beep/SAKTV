# Security policy

## Reporting a vulnerability

Do not open a public issue or pull request containing an exploit, API key, cookie, token, private stream URL, or unredacted HAR file.

Use GitHub's **Report a vulnerability** private reporting flow if it is enabled for this repository. The repository owner should enable private vulnerability reporting in GitHub's security settings before inviting public reports. If it is unavailable, contact the repository owner through a private channel listed on their GitHub profile and ask for a secure reporting path; do not publish sensitive details in a regular issue.

## Deployment and secret handling

- Keep `SAKTV_AI_API_KEY`, `SAKTV_REFRESH_TOKEN`, and any Cloudflare verification secrets in server-side secret storage only.
- Never add secrets, `.dev.vars`, cookies, or HAR captures to commits or public issue attachments.
- CORS is not authentication. Public API routes rely on Cloudflare rate limiting and provider-side quotas; report unexpected usage promptly and rotate affected secrets.
