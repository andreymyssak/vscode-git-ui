# Git UI

[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE.txt)

**A JetBrains-style Git workflow with the native look and feel of VS Code.**

If you've used the Git tool window in [IntelliJ IDEA](https://github.com/JetBrains/intellij-community), you'll recognize the layout. Your branches, commit graph, and changed files sit side by side below the editor.

Git UI uses VS Code's native menus, pickers, dialogs, and notifications. The panel follows [VS Code's theming guidelines](https://code.visualstudio.com/api/ux-guidelines/webviews) and picks up your UI font, colors, and file icons automatically.

Free and open source, with no subscriptions or paid tiers.

## Browse history and inspect changes

Git UI opens **Log** the first time you open a trusted Git workspace. Select a commit to see what changed. Open a file to compare revisions in VS Code's built-in diff editor.

![Browse commits, open a diff, search for pagination, and switch from Log to Worktrees in Git UI](assets/readme/browsing-dark.gif)

## Switch themes

When you switch themes, the commit graph updates with the editor. Git UI uses the same selection colors and focus outlines as Source Control.

![Switch between Dark Modern and Light Modern using VS Code's theme picker, with both the editor and Git UI changing together](assets/readme/themes.gif)

## Git Blame

![Annotate a file, follow a line's commit into Git UI, open another changed file, and annotate its native diff to trace an older commit](assets/readme/blame.gif)

Choose **Git UI: Annotate with Git Blame** from the editor's line-number menu to see who changed each line and when.

## Commit selected files in Source Control

In **Source Control**, expand **Git UI Changes** and check the files you want to commit. The other changes stay in your working tree. The Commit button shows the destination branch. Press **Cmd+Enter** on macOS or **Ctrl+Enter** on Windows and Linux to commit the checked files.

![Select one file from Staged Changes and one from Changes, then commit both to main and leave the other files untouched](assets/readme/changes.gif)

### Stashes

![Save unfinished changes in a stash, rename it, inspect a saved file in the native diff editor, and restore only that file](assets/readme/stashes.gif)

Keep unfinished work in named stashes. Restore a whole stash or just the files you need.

## More ways to work with Git

- Create, check out, rename, delete, update, merge, or rebase branches. Restore an accidentally deleted branch from its notification.
- Use **Force Push** in the **Git UI Changes** menu to update the current branch's upstream with a lease that protects intervening remote commits.
- Cherry-pick commits, edit messages, squash, or drop eligible commits. Create a branch or tag from a commit.
- Create a worktree for another branch, open it in this window or a new one, and remove it when finished.

Branch, commit, and worktree lists support multiple selection. Use VS Code's Source Control and editors to resolve conflicts.

During a checkout, merge, rebase, or update, the branch tree shows which branch is busy. Keep browsing commits or update an unrelated branch. Hover over the status in the header to see all active operations. [See two branch updates in progress](assets/readme/concurrent-updates.png).

## Your repositories stay yours

Git UI has no account, cloud backend, or analytics service. Fetch connects to your configured Git remotes using VS Code's Git authentication. Optional commit message generation uses a language model configured in VS Code and sends only the checked changes to that provider when you request it. You can edit the draft before committing.

## Feedback and contributions

After a failed or slow operation, open **Debug** in the bottom **Git UI** panel and choose **Copy diagnostic report** to copy up to 600 recent entries.

[Report a bug or suggest a feature](https://github.com/andreymyssak/vscode-git-ui/issues). To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md).

For security vulnerabilities, follow the private reporting instructions in [SECURITY.md](SECURITY.md).

## License

Authored code is [MIT licensed](LICENSE.txt). Bundled Microsoft code and libraries retain their licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
