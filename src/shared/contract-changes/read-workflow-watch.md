`inf:work:read-workflow` takes an optional `watch`: with `runId` alone, the home watches a running run that is not the task's own, such as another task's or a batch's, which a short read alone no longer watches.
A home without the change ignores `watch` and watches every running run a short read finds, as before.
