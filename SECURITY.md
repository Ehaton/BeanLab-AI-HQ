# Security

BeanLab HQ is designed to run on a private network and to hold the keys to your notes and your model providers.

## Design

- The server binds to `127.0.0.1`. Publish it only through `tailscale serve` (HTTPS, tailnet only) or another
  authenticated reverse proxy. Don't expose it to the internet: there are no user accounts. `HQ_TOKEN` adds a shared secret on top.
- Secrets live only in the env file (`/etc/beanlab-hq.env`, mode 600). The systemd unit runs as an unprivileged
  user with `ProtectSystem=strict` and write access to the vault only.
- Every file path from a request or from a model is confined to the vault; dot folders are off limits.
- Model tool calls are validated before they run, and per-area rules (deny, personal, read-only) are enforced in code.
- Clipped web pages are passed to models as untrusted data. That reduces prompt-injection risk but doesn't remove it,
  so keep an eye on what the agent proposes and review agent edits.
- HQ never writes to CouchDB.

## Reporting a problem

Please don't open a public issue for security problems. Contact the maintainer privately (GitHub profile), with
steps to reproduce. You'll get an answer as soon as possible.
