# Git UI

[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE.txt)

**Finally, a proper Git UI for VS Code. Completely free and open source. No subscriptions or paid tiers.**

Git UI helps you browse history, inspect changes, trace lines with Git Blame, commit the files you choose, and keep unfinished work in stashes. It opens comparisons in VS Code's native diff editor.

Inspired by the Git tool window in JetBrains' [IntelliJ IDEA Community Edition](https://github.com/JetBrains/intellij-community).

## Browse history and inspect changes

![Browse commits and branches, inspect a native diff, search history, update a branch with visible progress, and view worktrees while Git UI stays below the open editor in Dark Modern](assets/readme/browsing-dark.gif)

Start updates for several branches without leaving the Log. Progress appears beside each branch, and history refreshes have their own loading line. [See two updates in progress](assets/readme/concurrent-updates.png).

## Fits your VS Code theme

![Switch between Dark Modern and Light Modern using VS Code's theme picker, with both the editor and Git UI changing together](assets/readme/themes.gif)

The panel follows your VS Code theme.

## Git Blame

![Annotate a file, follow a line's commit into Git UI, open another changed file, and annotate its native diff to trace an older commit](assets/readme/blame.gif)

Choose **Git UI: Annotate with Git Blame** from the editor's line-number menu to see who changed each line and when.

## Improved Source Control

![Review Merge Changes, Staged Changes and Changes, abort a conflicted merge, then commit two checked files with a loading line while leaving other files unchanged](assets/readme/changes.gif)

See conflicts, staged edits and other changes in separate groups. Check the files you want to commit, and use the native editor to review changes or resolve conflicts. A loading line shows progress without moving the commit editor, and the file list follows changes made in VS Code or the terminal. The Commit button shows the destination branch. Use Cmd+Enter on macOS or Ctrl+Enter on Windows and Linux to commit the checked files.

While Git works, you can keep opening diffs, browsing stashes, or working in a separate repository.

### Stashes

![Save unfinished changes in a stash, rename it, inspect a saved file in the native diff editor, and restore only that file](assets/readme/stashes.gif)

Keep unfinished work in named stashes. Restore a whole stash or just the files you need.

## More ways to work with Git

- Create, check out, rename, delete, update, merge, or rebase branches. Restore an accidentally deleted branch from its notification.
- Use **Force Push** in the **Git UI Changes** menu to update the current branch's upstream with a lease that protects intervening remote commits.
- Cherry-pick commits, edit messages, squash, or drop eligible commits. Create a branch or tag from a commit.
- Create a worktree for another branch, open it in this window or a new one, and remove it when finished.

Branch, commit, and worktree lists support multiple selection. Use VS Code's Source Control and editors to resolve conflicts.

## Get started

Install Git UI and open a Git repository in VS Code. The **Git UI** tab in the bottom panel loads your branches and history automatically. In Source Control, expand **Git UI Changes** to find the **Commit** and **Stashes** tabs. You can hide the built-in Changes view if you prefer the checkbox workflow.

## Your repositories stay yours

Git UI has no account, cloud backend, or analytics service. Fetch connects to your configured Git remotes using VS Code's Git authentication. Optional commit message generation uses a language model configured in VS Code and sends only the checked changes to that provider when you request it. You can edit the draft before committing.

## Feedback and contributions

After a failed or slow operation, open **Debug** in the bottom **Git UI** panel and choose **Copy diagnostic report** to copy up to 600 recent entries.

[Report a bug or suggest a feature](https://github.com/andreymyssak/vscode-git-ui/issues). To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md).

For security vulnerabilities, follow the private reporting instructions in [SECURITY.md](SECURITY.md).

## License

Authored code is [MIT licensed](LICENSE.txt). Bundled Microsoft code and libraries retain their licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
