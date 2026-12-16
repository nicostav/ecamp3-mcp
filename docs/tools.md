# MCP tools

Reference of every tool the server registers. Update this file in the same commit that adds, changes or removes a tool.

## Conventions

- **Camps are given by name, never by ID.** A camp is matched case-insensitively on its short title, its title, or `Name (YYYY-MM-DD)` (name plus first period start). A name contained in exactly one camp also matches. Only camps the logged-in user collaborates on can be matched; prototype (template) camps are excluded.
- **Ambiguous or unknown names** return an error that lists the candidate camps with their start dates.
- **No IDs** appear in tool input, output or descriptions.
- **Roles** are shown with eCamp's own wording: `administrator` (API role `manager`), `member`, `guest`.
- **Results** contain a short summary line followed by the data in a JSON code block, marked as user-provided content from eCamp. Empty fields are omitted.
- **Errors** are readable messages (validation, permission, not found, ambiguous name). Unexpected errors are not passed on to the model.
- **Request cap:** at most 200 eCamp requests per tool call.
- All tools below are read-only.

## Read tools

### `list_camps`

The user's own camps.

|              |                                                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| Input        | none                                                                                                              |
| Output       | per camp: `name` (short title, or title), `title`, `motto`, `yourRole`, `periods` (`description`, `start`, `end`) |
| Requests     | 3 (camps, periods, collaborations)                                                                                |
| Not included | prototype camps, members, activities                                                                              |

Use it to see which camps exist and what they are called.

### `get_camp_members`

The people collaborating on one camp.

|          |                                                                                                                                                            |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (string): name or title, e.g. `Sola 2025`                                                                                                           |
| Output   | `camp` (resolved name with start date) and `members`: `name`, `email`, `role`, `status` (`established`, `invited`, `inactive`)                             |
| Order    | administrators first, then members, then guests; each sorted by name                                                                                       |
| Requests | 4 (camps, periods, collaborations of the camp, profiles of the camp)                                                                                       |
| E-mail   | from the member's profile, which eCamp lets every camp member read; for invitations to people without an account, the invite address. Omitted when unknown |
| Note     | invitations to people without an account show as `(invited, no account yet)`                                                                               |

Use it for questions like "who is in camp Sola 2025?".
