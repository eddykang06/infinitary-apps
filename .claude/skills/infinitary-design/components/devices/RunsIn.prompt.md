Whether a project's crew runs its commands in a working copy, in a local container or in a cloud sandbox.

**Runs in** stands right under Runs on (`RunsOn.prompt.md`) in the Tasks group of a project's page in Settings → Projects.
Runs on names the computer; Runs in names the place on that computer.
The personal workspace has no such row.

The title "Runs in", the description "Where its crewmates run their commands.
In a container, commands reach the network and the task’s own copy and folders, not the computer’s other files.
The container app must be installed and running on each computer that runs its tasks, or they do not start.
Tasks already started keep what they have.", and one native select, the same as Runs on.
It lists "Working copy", the default, then the group "Local container" with "Docker", "Podman" and "Apple container", and the group "Cloud sandbox" with "E2B", "boat.dev" and "Agent37".
A value this build does not know stays shown as a disabled option, never as a working copy.

When Runs on names one computer, each container app that cannot hold a task there carries why after a middle dot, the way Runs on marks a computer: "Docker · not installed", "Podman · not running", or "Docker · not on Windows yet".
A ready app carries nothing, and a marked one can still be chosen, since the app may be installed or started later.
With Automatic, or a computer that is out of reach, gone or older than the read, no app is marked.
The marks are what the computer said when the page opened or Runs on changed, so one can be a moment old; each start checks again.
A start that finds none says which app, on which computer, and what to do.

Collapsed, a project in a container adds "commands in Docker" after its other words.
A working copy adds nothing.

## Cloud sandbox

A provider needs a yes before the project's code first goes there, so picking one opens a form in place under the row, and nothing is saved until its button.
One sentence says what the yes covers: "This project’s code goes to E2B, which charges your account there while a sandbox runs."
Under it stand "E2B API key" while no working key is kept, "Monthly limit in US dollars", filled with 10, and "Stops after", filled with "30 minutes without work".
"Allow E2B" is the one filled button, disabled until a key it needs is typed, with Cancel beside it.
A limit that is not an amount above 0 saves nothing and says so under its field, here and in the row that takes its place.
Focus stays on the select, since on Linux and Windows each key there is already a choice and the next one may be on its way; Tab goes on to the key.
Enter allows, Escape or Cancel puts the old choice back, and focus returns to the select.
A refused key says so under its field.
A provider the first mate chose shows the same form without Cancel, since it is already the project's choice and waits for the yes.
A project allowed there before is asked nothing again while the key works.

Once allowed, three rows take the form's place:

- "Monthly limit", with "$1.20 used this month" under it and the amount in a field;
- "Stops after", a select of 15, 30 or 60 minutes without work;
- "E2B API key", with Remove, which says in place that every project's tasks there stop starting, and asks once more.

Runs on says that the tasks run at the provider and which computer reaches it, and offers no other computer.
The row's own note names the provider and the models that take no tasks there.
A refused or missing key brings the form back with why.

Never secure or isolated, and "sandbox" only for a provider's: the row says what commands reach, and promises no more.
