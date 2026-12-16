# Security policy

Report vulnerabilities through GitHub's private vulnerability reporting: open the **Security** tab of this repository and choose **Report a vulnerability**.

Do not open public issues for security problems.

## Credentials

The desktop extension asks for the eCamp password in its install form and Claude Desktop keeps it in the system keychain. The server holds the login cookies in memory only and never writes them to disk, to logs or to tool results.
