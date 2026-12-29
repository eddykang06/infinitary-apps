# What a direction says about merging

What a standing direction's own words say about merging is a `decisions` row of kind `merge-reading`, as its risk radar reading is (`MergeReadings`, `docs/decision-models.md`, "merge"):
`wake` holds the direction's id,
`rule` a hash of its words and the question's version, such as `words2`,
and `verdict` one of `permits`, `permits-bans-some`, `asks`, `bans-some`, `bans-all`, `nothing` and `unsure`.
It uses columns the table already has, so no migration adds it and the format revision stays 1.
A direction recorded before this question existed has no such row, so the app reads it at its next start, and merges nothing under that direction until then:
an approval kept from before the update waits for that read in its place in line.
An older build looks rows up by its own question's version, so it never takes one of these for a risk radar reading.

A risk radar reading recorded by `reading13` or later states one limit per dimension and what a passed review changes,
such as `limits low low low low low low low review medium`,
or `none` or `unsure` (`riskReading`, `src/core/decisions/riskLimits.ts`).
Earlier versions kept the name of a whole rule, such as `merge-all-low`.
Neither build meets the other's rows, since each looks up its own version, and one that cannot be read counts as not read.

A merge answer's `digest` may carry `account`, a short hash of the host and account the merge would show, beside its other parts.
An answer saved before it has none and names no account among what changed.

A merge answer recorded for a task set at its start to merge may carry two more reasons in `start.hold`:
`unpermitted`, where the cited direction's words do not permit merges,
and `banned`, where another direction forbids this one.
An older build cannot read either reason, so it drops the answer's `start` and reads the rest of the row.
A banned answer names the ban as its choice too, so an older build still leaves that merge to the person.
Its `start` may also carry `reviewed`,
true where only a passed Careful review let the change through,
so the review is checked again when the merge is made.
An older build strips it and does not check again.

An answer names all three questions' versions, such as `merge15+reading13+words2`.
One recorded at an earlier version is never reused:
an approval waiting under a direction is asked again at the same version,
and one a task's start set goes on where the cited direction's words read as permitting merges and no direction forbids any,
is asked again where a direction forbids only some merges or the cited one got no reading,
and ends otherwise.
One that left the merge to the person still does, until the change is offered again:
an update that reads the directions anew merges nothing by itself.
