# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.2.0] - 2026-12-17

### Added

- Setting "Confirm every change" (`ECAMP_CONFIRM_WRITES`, in the install form): when on, every write shows a summary and waits for confirmation.

### Changed

- Writes no longer ask for confirmation by default. Only `remove_responsible` and `invite_member` always ask; set `ECAMP_CONFIRM_WRITES=true` for the previous behaviour.

### Fixed

- An empty optional field of the install form (such as allowed camps) no longer reaches the server as the placeholder text `${user_config.…}`, which blocked every write.

## [0.1.1] - 2026-12-16

### Fixed

- Requests identify the client with a `User-Agent` of its own (`ecamp3-mcp/<version>`). Cloudflare in front of `app.ecamp3.ch` blocks Node's default identity with a 403, so every call failed there.
- A web page from a firewall in front of eCamp is no longer reported as a missing permission; the message says the connection was refused before sign-in.

## [0.1.0] - 2026-12-16

### Added

- Desktop extension (`.mcpb`) for Claude Desktop with an install form for the eCamp address, e-mail, password, read-only mode and allowed camps. A tag `vX.Y.Z` builds it and publishes a GitHub release whose notes are the matching changelog section; `npm run package` builds it locally.
- `ECAMP_API_URL` accepts a bare host such as `https://app.ecamp3.ch` (meaning `/api`), and the cookie prefix is derived from the host when `ECAMP_COOKIE_PREFIX` is not set.
- The server reports the version of `package.json`.
- Read tool `get_material_lists` and write tool `update_material_list`: show the material lists of a camp, and rename one.
- Write tool `add_material_list`: add a material list to a camp.
- Write tools `add_text_section`, `update_text_section`, `update_storyboard` and `add_material_item`: add a text block, change or extend one, add or change a storyboard row, and add an item to the material of an activity. Text written to eCamp is read back and differences are reported.
- Write tool `remove_responsible`: take a person off the responsible people of an activity. It is the only delete this server performs.
- Read tool `get_current_user`: the name and e-mail address of the logged-in user, so "me" and "my tasks" need no name. `assign_responsible` accepts "me" as the person.
- Write tool `assign_responsible`: make a camp member responsible for an activity.
- Write tools `create_activity`, `update_activity` and `schedule_activity`: create an activity with a category and time slot, change its title, location, category or state, and add or move time slots.
- `create_camp` takes further periods (`morePeriods`, e.g. a preparation day), names the main period "Hauptlager" when no name is given, and only asks for required details.
- Write tools `invite_member` and `update_member_role`: invite a person to a camp by e-mail with a role, or change a member's role.
- Write tools `add_activity_state` and `update_activity_state`: add an activity state to a camp, or rename one.
- Write tools `add_category` and `update_category`: add a category to a camp, or change its name, short name, colour or numbering.
- Write tool `update_period`: renames a period or changes its first and last day; asks whether scheduled activities move along with a new first day.
- Write tool `add_period`: adds a period to a camp; refuses days that overlap an existing period.
- Write tool `update_camp`: changes title, motto, address and course details of a camp; shows the changes for confirmation.
- `list_camp_templates` tool: the templates a new camp can start from, with their categories.
- Write tool `create_camp`: creates a camp with one period, optionally from a template; asks for missing details and a confirmation (in a form when the client supports it). Not registered with `ECAMP_READ_ONLY=true`.
- MCP server over stdio with the read-only `list_camps` tool (camps, periods and your role).
- `get_camp_members` tool: members of a camp with e-mail address, role and status.
- Camps are given by name (short title, title or `Name (date)`); ambiguous names list the candidates. No tool input or output contains IDs.
- `docs/tools.md` documents every tool.
- Failed tool calls return a short plain message (no status codes, paths or setting names); technical details go to stderr only.
- Report tool `program_stats`: programme hours per category and day, for one camp or all your camps.
- Report tool `responsibility_report`: activities and hours per person, members without activities and unassigned activities.
- Report tool `find_incomplete_activities`: activities without responsible, time slot or content, optionally by progress label.
- Report tool `material_summary`: material of a camp added up per article and unit, with lists and activities; optional filter by material list.
- Report tool `get_schedule`: the programme of a camp as a timeline per day, optionally for one day.
- Report tool `find_conflicts`: people or locations booked twice at the same time and time slots outside the camp periods.
- Read tool `get_day_responsibles`: who is responsible for each day of a camp, and which days have nobody.
- `get_camp_overview` also shows the number of members, days without a responsible person and material items.
- Read tool `get_checklist_coverage`: which checklist items are covered by which activities.
- `get_activity` shows checklist items and the comments (with replies) of the activity.
- Read tool `search_activities`: free-text search over titles, locations and content, in one camp or all your camps.
- Read tools `get_camp_overview`, `list_activities` (filters: category, date, responsible) and `get_activity` (details and content as Markdown).
