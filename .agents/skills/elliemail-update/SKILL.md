---
name: elliemail-update
description: Update the Ellie Mail fork to the latest production Tuta desktop release, or check whether an upstream update is available. Use for Ellie Mail fork maintenance and release recovery in this repository.
---

Read [the fork maintenance guide](../../../fork-maintenance/README.md) from the Ellie Mail repository and run the helper from the repository root.

- For an availability check, run `./fork-maintenance/update-from-upstream-release.sh --check`.
- For an update, including a bare `$elliemail-update` invocation, run `./fork-maintenance/update-from-upstream-release.sh`. The helper validates the fork, publishes the GitHub source release, and installs the signed local macOS app. For validation-only requests, use `--validate-only`.
- If the rebase stops, preserve the intent of the Ellie patches and the new upstream behavior, resolve the conflicts, and finish the same release using the `--finish` command printed by the helper. Preserve any existing publication lease when retrying. Follow the guide on remote divergence or dirty sources.
- Wait for the requested operation to finish. Read stage logs on failure. For a completed update, report the GitHub Release link, installed app, and backup branch when one was created.
