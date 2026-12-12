# VEZILKA Hackathon 2026 — Project Foundation

## Setup

1. Copy `.env.example` to `.env` and fill in your team's keys and `QWEN_MODEL` from Discord:
   ```bash
   cp .env.example .env
   ```
2. Never commit `.env` or `.stack-data/`.
3. When ready to deploy to RepoRun (`https://reporun.finki.net.mk`):
   - Connect your Git-over-SSH repository and add RepoRun's deploy key.
   - Set `LITELLM_BASE_URL`, `LITELLM_API_KEY`, and `QWEN_MODEL` in RepoRun's stack environment variables.
   - Ensure `stack.yml` keeps `access: type: team` and `docker-compose.yml` stays within your team quota (2 CPUs, 2 GB RAM, 4 GB disk).
