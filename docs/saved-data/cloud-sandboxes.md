# Cloud sandboxes

The migration `src/core/storage/migration-steps/cloud-sandboxes.ts` adds three tables (`docs/worker-environments.md`, "Cloud sandboxes"):

- `cloud_terms`: for each project, the providers its code may go to, each with when the person said yes, its monthly limit in US dollars and its lease in minutes.
  A project with no row has no yes.
- `cloud_spending`:
  one row for each stretch of time a machine was given,
  with its project,
  its price for an hour and the most it can cost once stopped,
  both in millionths of a dollar,
  and the month it began in.
- `cloud_keys`: for each provider, the reference of the entry in Secrets that holds its key, never the key, and whether the provider turned it down.

`CloudSpendingStore` alone writes the first two and `CloudKeyStore` the third, and no published view reads them.
All three are empty on every existing install, so nothing there changes.
A provider's name only a newer build knows is kept: its yes grants nothing, and its key's entry is not forgotten.

`environment.json` of a task at a provider has `home` while all that only the machine held is on the computer.
The driver keeps its record of each id, and an SSH key of its own for boat.dev and Agent37, in the app's `environments` folder.
The machines themselves are at the provider, and end by their lease whatever becomes of this data.

An older build refuses the profile, because its migration history names a migration it does not know (`docs/saved-data-compatibility.md`, "Before services start").
Dropping the three tables and the migration's history row undoes it, and a key's entry is then named by nothing, as any left entry is (`docs/secrets.md`, "App sign-ins").
The format revision therefore stays at 1.
