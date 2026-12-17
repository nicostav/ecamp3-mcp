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
- **Read-only tools** are marked as such. Write tools are only registered when `ECAMP_READ_ONLY` is off, and with `ECAMP_ALLOWED_CAMPS` set they refuse every write that is not to one of the listed camps (so they cannot create new camps).
- **Missing input and confirmation:** write tools take every detail as optional and ask the user for what is missing. If the client can show forms (MCP elicitation), the user is asked in a form; otherwise the tool answers with what to ask in the chat and the model calls it again. With `ECAMP_CONFIRM_WRITES=true` nothing is written before the user has confirmed a summary: through a form when possible, otherwise by calling again with `confirm` set to true. By default (`false`) writes happen right away, without the summary and `confirm`. `remove_responsible` and `invite_member` ask for confirmation whatever the setting. Where a tool below says "after confirmation", this applies.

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

### `list_camp_templates`

The templates a new camp can start from.

|          |                                                     |
| -------- | --------------------------------------------------- |
| Input    | none                                                |
| Output   | per template: `name`, `motto`, `categories` it sets |
| Requests | 2 (templates, categories)                           |

Use it to see which templates `create_camp` accepts.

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

### `get_camp_overview`

Summary of one camp.

|          |                                                                                                                                                                                                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (string): name or title                                                                                                                                                                                                                                                                                       |
| Output   | `name`, `title`, `motto`, `yourRole`, `periods` (with `days`), `members` (count), `daysWithoutResponsible` (count), `materialItems` (count), `categories`, `activities` (count), `withoutSchedule` (activities without a time slot), `byCategory` (count and scheduled hours), `progress` (count per progress label) |
| Requests | 7 (camps, periods, activities, categories, collaborations, days, material items)                                                                                                                                                                                                                                     |

Use it for questions like "how is the programme of Sola 2025 split up?".

### `list_activities`

The activities (blocks) of one camp, sorted by start time; activities without a time slot come last.

|              |                                                                                                                                                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input        | `camp` (string); optional filters `category` (short name like `LS`, or name), `date` (`YYYY-MM-DD`, matches any time slot starting that day), `responsible` (part of a person's name). Filters combine with "and" |
| Output       | per activity: `title`, `category`, `location`, `progress`, `schedule` (`number`, `start`, `end` as `YYYY-MM-DD HH:mm`), `responsible` (names)                                                                     |
| Requests     | 7 (camps, periods, activities, categories, collaborations, days, material items)                                                                                                                                  |
| Errors       | an unknown `category` returns the camp's categories                                                                                                                                                               |
| Not included | content of the activities (see `get_activity`)                                                                                                                                                                    |

Times are shown as eCamp returns them: eCamp stores the wall-clock time and its own interface shows it unchanged, so nothing is converted to a time zone.

### `get_activity`

One activity with its content.

|              |                                                                                                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input        | `camp` (string), `activity` (string): the title, or `Title (YYYY-MM-DD HH:mm)` when several activities share a title                                                                                                 |
| Output       | the fields of `list_activities` plus `content` (Markdown), `contentNotShown` (content types that are not rendered) and `comments` (threads, oldest first, with author, date, text, `resolved` and `replies`)         |
| Requests     | 6 (camps, periods, activities, categories, collaborations, content nodes), plus 1 for the comments, 1 for material list names when the activity has material, and 2 for the checklists when it has a checklist block |
| Content      | texts (headed by their type, e.g. `Notes`), storyboards (time, program, responsible), checked options of selections and material (quantity, unit, article, list). Empty content is left out                          |
| Not rendered | other content types; their names are listed in `contentNotShown`                                                                                                                                                     |

Title matching is case-insensitive; a title contained in exactly one activity also matches. Unknown or ambiguous titles return an error that lists the activities with their start times.

## Reports

Reports only read data and compute from it. The calculations are pure functions in `src/reports/`.

### `program_stats`

Programme time per category and per day.

|          |                                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Input    | `camp` (string, optional: all your camps when left out), `from` and `to` (`YYYY-MM-DD`, optional)                                          |
| Output   | per camp: `totalHours`, `activities`, `withoutSchedule`, `byCategory` (activities, hours, share in %), `byDay` (hours, hours per category) |
| Requests | 2 (camps, periods) plus 3 per camp (activities, categories, collaborations)                                                                |

A time slot counts for the day it starts on, in the times eCamp returns. Activities without a time slot are only counted in `withoutSchedule`. `from` and `to` limit the days (inclusive).

### `responsibility_report`

Activities and programme hours per person in one camp.

|          |                                                                                                                                                     |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (string), `person` (string, optional: part of a name)                                                                                        |
| Output   | `people` (activities, hours, hours per category, activity list with start), `withoutActivities` (members), `unassigned` (activities, hours, titles) |
| Requests | 7 (camps, periods, activities, categories, collaborations, days, material items)                                                                    |

The hours of an activity count in full for each of its responsible people, so the sum over people can exceed the programme hours. People are sorted by hours. `person` limits `people` and `withoutActivities` to matching names.

### `find_incomplete_activities`

Activities that still miss something.

|          |                                                                                                                                                                                               |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (string, optional: all your camps when left out), `checks` (optional: `no responsible`, `no time slot`, `no content`; default all), `progress` (optional: a progress label, or `none`) |
| Output   | per camp: `checked` (number of activities) and `incomplete` (title, category, progress, start, `missing`)                                                                                     |
| Requests | 2 (camps, periods) plus 3 per camp (activities, categories, collaborations), plus 1 per camp for the content when `no content` is checked                                                     |

An activity has no content when none of its texts, storyboards, selections or material is filled in. Content types that are not rendered (such as checklists) count as content. `progress` is compared case-insensitively.

### `material_summary`

Material of one camp, added up.

|          |                                                                                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Input    | `camp` (string), `list` (string, optional: name of a material list, e.g. `Coop`)                                                                       |
| Output   | `rows` per article and unit: `quantity` (sum), `withoutQuantity` (entries without a quantity), `entries`, `lists`, `activities`; and `entries` (total) |
| Requests | 7 (camps, periods, activities, categories, collaborations, days, material items) plus 3 (material items, material lists, content nodes)                |

Articles are matched case-insensitively and entries with different units stay separate rows. Entries without an article are skipped. An unknown list name returns the camp's lists. Entries that belong to a list but to no activity (for example a packing list) have an empty `activities`.

### `get_schedule`

The programme of one camp as a timeline.

|          |                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (string), `date` (`YYYY-MM-DD`, optional: one day only)                                                                           |
| Output   | `days`, each with `date` and `slots` in time order: `start`, `end`, `title`, `number`, `category`, `location`, `progress`, `responsible` |
| Requests | 7 (camps, periods, activities, categories, collaborations, days, material items)                                                         |

One entry per time slot: an activity with several slots appears once per slot, on the day the slot starts. `end` has a date when it is on another day. Activities without a time slot are left out; `list_activities` and `find_incomplete_activities` show them.

### `find_conflicts`

Scheduling problems in a camp.

|          |                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (string, optional: all your camps when left out), `checks` (optional: `person double-booked`, `location double-booked`, `outside period`; default all) |
| Output   | per camp: `conflicts` (total number) and `list` (at most 100): `type`, `who` (person or location), `first` and `second` (title, start, end)                   |
| Requests | 2 (camps, periods) plus 3 per camp (activities, categories, collaborations)                                                                                   |

Two slots conflict when they overlap and belong to different activities; slots that only touch (one ends when the next starts) do not. Parallel activities of different people in different places are not reported. Persons and locations are compared case-insensitively; empty locations are ignored. A slot is outside the periods when it starts before the first day, or ends after midnight at the end of the last day of every period.

### `get_day_responsibles`

Who is responsible for which day of a camp.

|          |                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (string), `date` (`YYYY-MM-DD`, optional), `person` (string, optional: part of a name)           |
| Output   | `days` (`date`, `day` number, `responsible` names) and `withoutResponsible` (dates of days with nobody) |
| Requests | 2 (camps, periods) plus 2 (days with their responsibles, collaborations)                                |

These are the day responsibles of eCamp, not the responsible people of activities. `person` keeps only the days of matching people; `withoutResponsible` is then empty. Invited people without an account show as `(invited, no account yet)`.

### `search_activities`

Free-text search over activities, to find programme of this or earlier camps.

|          |                                                                                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `query` (string), `camp` (string, optional: all your camps when left out)                                                                             |
| Output   | the matches (at most 30): `camp`, `title`, `start`, `category`, `location`, `foundIn` (`title`, `location`, `content`) and a `snippet` of the content |
| Requests | 2 (camps, periods) plus 4 per camp (activities, categories, collaborations, content)                                                                  |

All words of the query must occur, each as part of a word, case-insensitive; a phrase in quotes stays together. The search covers titles, locations and the rendered content (texts, storyboards, selections, material). Activities whose title matches come first, then those whose location matches. With many camps the request limit of one tool call (200) applies; name a camp then. The full content of a match is available from `get_activity`.

### `get_checklist_coverage`

Which items of the camp checklists are ticked in which activities.

|          |                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------- |
| Input    | `camp` (string), `checklist` (string, optional: part of a checklist name)                      |
| Output   | per checklist: `covered` (item with its activities) and `notCovered` (items no activity ticks) |
| Requests | 2 (camps, periods) plus 6 (activities, categories, collaborations, checklists, items, content) |

Items that only group other items are left out; sub-items are named with their parents.

## Write tools

Write tools change data in eCamp. They are not registered in read-only mode. They delete nothing, with one exception: `remove_responsible` removes a responsible person from an activity.

### `create_camp`

Create a camp with a main period and optionally further periods.

|          |                                                                                                                                                                                                                                                                                                                                                                                              |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `title` (at most 32 characters), `start` and `end` (`DD.MM.YYYY` or `YYYY-MM-DD`, both days included), `template` (name of a template camp or `none`), optional `periodName` ("Hauptlager" when not given), `morePeriods` (further periods with `name`, `start` and an `end` that defaults to `start`), `shortTitle`, `motto`, and `confirm` (set only after the user agreed to the summary) |
| Output   | `name`, `title`, `motto`, `period` (with `days`), `template` and the `categories` the camp got from the template                                                                                                                                                                                                                                                                             |
| Requests | 4 before creating (camps, periods, templates) plus 2 when creating (the camp, its categories)                                                                                                                                                                                                                                                                                                |

Without `title`, `start`, `end` or `template` (when templates exist) the tool asks the user for them, see Conventions. The template decides which categories the new camp has; `none` creates a camp without categories. The summary shown for confirmation also says when you already have a camp with the same title. The user becomes administrator of the new camp. Further periods, such as a preparation day before the camp, come from `morePeriods` and are created together with the camp; periods must not overlap. The address and other camp details are not set by this tool.

### `update_camp`

Change details of an existing camp.

|          |                                                                                                                                                                                                                                                                                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (name), any of `title`, `shortTitle`, `motto`, `location`, `street`, `zipcode`, `city`, `organizer`, `kind`, `coach`, `courseNumber`, `courseKind`, `trainingAdvisor`, `askFor` (details the user named without a new value) and `confirm` (set only after the user agreed to the changes shown). An empty string removes a value; a missing one keeps it |
| Output   | `camp`, `changed` (`field`, `from`, `to`), and `notStored` when eCamp kept a different value                                                                                                                                                                                                                                                                     |
| Requests | 3 before changing (camps, periods, the camp) plus 1 when changing                                                                                                                                                                                                                                                                                                |

The values to change come from the request. A detail the user named without a new value is listed in `askFor`, and a missing camp is asked the same way: one form with the choice of the user's camps and a field per detail, otherwise the chat. The confirmation shows one line per change (`Motto: Piraten → Weltraum`). Values equal to the current ones are left out; when nothing differs, nothing is sent. Maximum lengths: 32 characters for title and short title, 128 for motto and address, 64 for the course details. The sharing setting, periods and members are not changed by this tool.

### `add_period`

Add another period to an existing camp.

|          |                                                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (name), `periodName` (at most 32 characters), `start` and `end` (`DD.MM.YYYY` or `YYYY-MM-DD`, both days included), and `confirm` (set only after the user agreed to the summary) |
| Output   | `camp`, `period` (`description`, `start`, `end`, `days`) and `periodsInCamp`                                                                                                             |
| Requests | 2 before adding (camps, periods) plus 1 when adding                                                                                                                                      |

A missing camp and missing details are asked in one form (or in the chat), then the summary is confirmed. The days must not overlap a period the camp already has; the tool refuses them with the name and dates of that period. Changing or removing an existing period is not done by this tool.

### `update_period`

Change the name, first day or last day of an existing period.

|          |                                                                                                                                                                                                                                                                                    |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (name), `period` (its name or one of its days), any of `periodName`, `start`, `end` (`DD.MM.YYYY` or `YYYY-MM-DD`), `moveProgramme`, `askFor` (`periodName`, `start`, `end`: named without a new value) and `confirm` (set only after the user agreed to the changes shown) |
| Output   | `camp`, `period` (`description`, `start`, `end`, `days`) and, when activities were scheduled and the first day changed, `activities` (moved along, or kept on their dates)                                                                                                         |
| Requests | 4 before changing (camps, periods, the camp's periods, schedule entries) plus 1 when changing                                                                                                                                                                                      |

A missing camp or new value is asked in one form (or in the chat), a missing period is chosen from the camp's periods when it has several. The confirmation shows one line per change. When the first day changes and activities are scheduled in the period, the user decides whether they move along with it (same times relative to the start) or stay on their dates; in a form this is part of the confirmation, otherwise the tool asks for `moveProgramme`. The tool refuses days that overlap another period of the camp and days that would leave scheduled activities outside the period.

### `add_category`

Add a category (a type of programme with a short name, colour and numbering) to a camp.

|          |                                                                                                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (name), `name` (at most 32 characters), `short` (at most 16), `color` (Red, Orange, Yellow, Green, Blue, Purple, Pink, Brown, Grey, or `#RRGGBB`), `numbering` and `confirm` (set only after the user agreed) |
| Output   | `camp`, `category` (`name`, `short`, `color`, `numbering`)                                                                                                                                                           |
| Requests | 2 before adding (camps, periods) plus 1 when adding                                                                                                                                                                  |

`numbering` is `numbers` (default, not asked), `lowercase letters`, `capital letters`, `lowercase roman numerals`, `capital roman numerals` or `none`. A missing camp, name, short name or colour is asked in one form (or in the chat). Nothing is added before the user confirms the summary.

### `update_category`

Change the name, short name, colour or numbering of an existing category.

|          |                                                                                                                                                          |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (name), `category` (name or short name), any of `name`, `short`, `color`, `numbering`, `askFor` (details named without a new value) and `confirm` |
| Output   | `camp`, `category` (`name`, `short`, `color`, `numbering`)                                                                                               |
| Requests | 3 before changing (camps, periods, the camp's categories) plus 1 when changing                                                                           |

A missing camp or new value is asked in one form, a missing category is chosen from the camp's categories. The confirmation lists only what differs; only those fields are sent.

### `add_activity_state`

Add an activity state (the progress of an activity, such as "In planning") to a camp, after the existing ones.

|          |                                                                        |
| -------- | ---------------------------------------------------------------------- |
| Input    | `camp` (name), `stateName` (at most 32 characters) and `confirm`       |
| Output   | `camp`, `state`, `statesInCamp`                                        |
| Requests | 3 before adding (camps, periods, the camp's states) plus 1 when adding |

A missing camp or name is asked in one form (or in the chat). The tool refuses a name the camp already has. Nothing is added before the user confirms the summary, which lists the existing states.

### `update_activity_state`

Rename an activity state of a camp.

|          |                                                                                            |
| -------- | ------------------------------------------------------------------------------------------ |
| Input    | `camp` (name), `state` (its current name), `newName` (at most 32 characters) and `confirm` |
| Output   | `camp`, `state` (the new name)                                                             |
| Requests | 3 before changing (camps, periods, the camp's states) plus 1 when changing                 |

A missing camp is asked first, then a missing state and new name in one form. The tool refuses an unchanged name and a name another state of the camp has.

### `invite_member`

Invite a person to a camp by e-mail address, with a role.

|          |                                                                                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (name), `email`, `role` (`guest`, `member` or `administrator`) and `confirm` (set only after the user agreed to the summary) |
| Output   | `camp`, `email`, `role`, `status`                                                                                                   |
| Requests | 5 before inviting (camps, periods, collaborations, profiles) plus 1 when inviting                                                   |

A missing camp, e-mail address or role is asked in one form (or in the chat). The person receives an invitation by e-mail from eCamp. The tool refuses invalid addresses and people who are already in the camp or invited. `administrator` is eCamp's role `manager`.

### `update_member_role`

Change the role of a member of a camp, or of someone invited.

|          |                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------- |
| Input    | `camp` (name), `member` (name or e-mail address), `role` (`guest`, `member` or `administrator`) and `confirm` |
| Output   | `camp`, `person`, `role`                                                                                      |
| Requests | 4 before changing (camps, periods, collaborations, profiles) plus 1 when changing                             |

A missing camp is asked first, then a missing person and role in one form. The tool reports an unchanged role without writing. Changes the eCamp API does not allow (for example to your own role) are reported as its error. Nobody is removed.

### `create_activity`

Create an activity in a camp: title, category and one time slot. Its content comes from the category.

A missing camp, title, start, end or category is asked in a form (or in the chat). Times are `12.07.2027 09:30` or `2027-07-12T09:30`; the end may be only a time (same day). The start must be inside a period. Optional: `location`, `state` (never asked). Nothing is created before the user confirms the summary.

### `update_activity`

Change the title, location, category or state of an activity. Missing camp and activity are asked; details the user wants to change without a value go in `askFor`. An empty location clears it. Only changed fields are written, after confirmation.

### `schedule_activity`

Add a time slot to an activity or move one. Asks for camp, activity, add or move, which slot (when several) and the new start and end. The start must be inside a period. Written after confirmation.

### `assign_responsible`

Make a camp member responsible for an activity, in addition to those already responsible. Asks for a missing camp, activity and person (name or e-mail address). Reports when the person already is responsible. Written after confirmation.

### `get_current_user`

The name and e-mail address (when eCamp shares it) of the logged-in user. Used when the user speaks of themselves, e.g. to list the activities they are responsible for with `list_activities` and its `responsible` filter. `assign_responsible` also accepts "me" as the person.

### `remove_responsible`

Take a person off the responsible people of an activity. Asks for a missing camp, activity and person (a name from the activity's responsible people, or "me"). Written after confirmation. Like every write it is refused in read-only mode and for camps outside `ECAMP_ALLOWED_CAMPS`.

### `add_text_section`

Add a new text block (heading and text) to an activity. Asks for a missing camp, activity and text. The heading is optional (default "Notes", at most 32 characters). The text is Markdown and goes into the first slot of the activity's layout, after the existing content. The stored text is read back; if eCamp changed it, the result says so and shows the stored version. Written after confirmation.

### `update_text_section`

Replace or extend (`mode`: `replace` or `append`) the text of an existing text block, e.g. "Notes" or "Storycontext". Asks for a missing camp, activity, block and text; the block is chosen by name. The summary shows the old and new text. The stored text is read back and differences are reported. Written after confirmation.

### `update_storyboard`

Add a row to the storyboard of an activity (`action` `add`, the default) or change one (`change`, `row` counted from 1). A row has a time, a program (Markdown) and a responsible (free text). The empty first row of a new storyboard is filled instead of adding below it. Details the user wants to set without a value go in `askFor`. The result lists all rows. The activity must already have a storyboard. Written after confirmation.

### `add_material_item`

Add an item (article, optional quantity and unit) to the material of an activity, in one of the camp's material lists. Asks for a missing camp, activity, article and, when the camp has several lists, the list. A material block is added to the activity when it has none. Written after confirmation.

### `add_material_list`

Add a material list (e.g. "Baumarkt") to a camp. Asks for a missing camp and name (at most 32 characters). Refuses a name the camp already has. Written after confirmation. Items are added with `add_material_item`.

### `get_material_lists`

The material lists of a camp with the number of items in each; lists that belong to one person are marked `personal`.

### `update_material_list`

Rename a material list. Asks for a missing camp, list and new name (at most 32 characters). Refuses a name the camp already has. Written after confirmation.
