# ecamp3-mcp

MCP server for [eCamp v3](https://www.ecamp3.ch). It lets an AI assistant create camps and activities, fill them with content, and compute reports across camps through the existing eCamp REST API.

Unofficial project; not developed or endorsed by the eCamp team.

## Install in Claude Desktop

1. Download `ecamp3-mcp-<version>.mcpb` from the [latest release](../../releases/latest).
2. Open the file (double click, or drag it into Claude Desktop) and choose **Install**.
3. Fill in the form: the eCamp address (default `https://app.ecamp3.ch`), your e-mail address and your password. The password is kept in the system keychain.

If you sign in to eCamp with MiData or Google, set a password in your eCamp profile first and use it here. Optional settings: _Read only_ turns off every tool that changes data; _Allowed camps_ limits changes to the camps you list.

If eCamp is protected against automated access and answers with a refusal before sign-in, the operators of that eCamp have to allow this client (it identifies itself as `ecamp3-mcp/<version>`).

Removing a person from an activity and sending an invitation always ask for confirmation. For every other change the install form has a "Confirm every change" switch (`ECAMP_CONFIRM_WRITES`, off by default): when on, a summary is shown first and the change is only written after you agree. Build the file yourself with `npm run package`.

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
