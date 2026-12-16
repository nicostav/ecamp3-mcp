# ecamp3-mcp

MCP server for [eCamp v3](https://www.ecamp3.ch). It lets an AI assistant create camps and activities, fill them with content, and compute reports across camps through the existing eCamp REST API.

Unofficial project; not developed or endorsed by the eCamp team.

## Usage with OpenCode

Build the image and register it as an MCP server. Name the key with an `mcp_` prefix: OpenCode derives permission names from it, so rules like `mcp_*` apply.

```bash
docker build --target runtime -t ecamp3-mcp:dev .
```

```jsonc
// opencode.jsonc
"mcp": {
  "servers": {
    "mcp_ecamp": {
      "type": "local",
      "command": [
        "docker", "run", "--rm", "-i",
        "-e", "ECAMP_API_URL=https://<your-ecamp>/api",
        "-e", "ECAMP_EMAIL", "-e", "ECAMP_PASSWORD",
        "ecamp3-mcp:dev"
      ],
      "environment": { "ECAMP_EMAIL": "...", "ECAMP_PASSWORD": "{env:ECAMP_PASSWORD}" }
    }
  }
}
```

Configuration variables are listed in [AGENTS.md](AGENTS.md#2-configuration). For a local eCamp instance in Docker, use `http://host.docker.internal:3000/api`, add `--add-host host.docker.internal:host-gateway` and set `ECAMP_COOKIE_PREFIX=localhost_`. Without it the prefix is derived from the host name, which is right for a public address like `app.ecamp3.ch` but not for `host.docker.internal`.

## Documentation

- [docs/tools.md](docs/tools.md): every MCP tool, its input and output.
- [AGENTS.md](AGENTS.md): architecture, configuration and conventions.

Open work is tracked in the plans folder, not in this repo.

## Security

See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
