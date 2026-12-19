# Changelog

## [0.7.0](https://github.com/andreymyssak/vscode-git-ui/compare/v0.6.1...v0.7.0) (2026-12-19)

### Features

- **log:** show active and queued branch operations and disable conflicting checkouts, merges and rebases ([15db230](https://github.com/andreymyssak/vscode-git-ui/commit/15db23083ebdcf38c34dc1c2002c66afacb70a4c))

### Bug Fixes

- **log:** keep merges and rebases running while you browse other commits ([cbcb99d](https://github.com/andreymyssak/vscode-git-ui/commit/cbcb99d91f36b4bb8c924a5887acecf94b95b49a))
- **startup:** open Git UI on Log once per trusted Git workspace and respect later panel choices ([a57ad7c](https://github.com/andreymyssak/vscode-git-ui/commit/a57ad7c17ebb860db7e50710924fd7cf22285e7d))

### Performance Improvements

- load Log and Source Control separately to reduce the code each view loads ([ffdda2d](https://github.com/andreymyssak/vscode-git-ui/commit/ffdda2d1cc91389e01aeedf986bedd5df6f14cb5))

## [0.6.1](https://github.com/andreymyssak/vscode-git-ui/compare/v0.6.0...v0.6.1) (2026-12-02)

### Bug Fixes

- **debug:** show failed Git action details and copy them separately ([1e1d360](https://github.com/andreymyssak/vscode-git-ui/commit/1e1d3606d86f514330c8a9789b12989ef998809d))
- **log:** allow branch updates past removed detached worktrees ([5395403](https://github.com/andreymyssak/vscode-git-ui/commit/5395403521527c8b01398b2f6479ef5014e9bc27))
- **log:** open selected file diffs during background refresh ([38bf621](https://github.com/andreymyssak/vscode-git-ui/commit/38bf62120e29029e5e6b78d22f5d80eec21f4df6))

## [0.6.0](https://github.com/andreymyssak/vscode-git-ui/compare/v0.5.1...v0.6.0) (2026-12-02)

### Features

- add copyable Debug reports and Force Push, match VS Code tabs, and speed up checkout and commits ([36a14ea](https://github.com/andreymyssak/vscode-git-ui/commit/36a14eaa643bdb704119ee1dd715bb95e014e53e))

### Bug Fixes

- **log:** keep selected file previews opening during background refresh ([8b59583](https://github.com/andreymyssak/vscode-git-ui/commit/8b595838f6985ab26fc2a957c9dd3d4727e4d6ec))

## [0.5.1](https://github.com/andreymyssak/vscode-git-ui/compare/v0.5.0...v0.5.1) (2026-12-02)

### Performance Improvements

- overlap branch updates and speed up diffs and stash restores ([8d51b01](https://github.com/andreymyssak/vscode-git-ui/commit/8d51b01b49218ec3794480366770071d50689632))

## [0.5.0](https://github.com/andreymyssak/vscode-git-ui/compare/v0.4.2...v0.5.0) (2026-10-16)

### Features

- load large histories and file lists incrementally with optional Git cache optimization ([078ae84](https://github.com/andreymyssak/vscode-git-ui/commit/078ae8448cfda348df5a6c01d560ceee5be24d55))

### Bug Fixes

- **blame:** open commits clicked while a history refresh is pending ([a1f08ec](https://github.com/andreymyssak/vscode-git-ui/commit/a1f08ecf66676ebf0f923a77075434fbd82b83bc))
- **blame:** preserve the latest commit jump across repository refreshes ([2ecbdda](https://github.com/andreymyssak/vscode-git-ui/commit/2ecbdda1024c5845ecf8694648e132b7cdfbae99))
- **log:** dismiss reference popups when leaving the view or replacing history ([3167985](https://github.com/andreymyssak/vscode-git-ui/commit/3167985ef4543c49de8e13c05d5d08a52bb25952))

## [0.4.2](https://github.com/andreymyssak/vscode-git-ui/compare/v0.4.1...v0.4.2) (2026-10-15)

### Bug Fixes

- Reconnect Log and Changes after a repository reopens, and ignore results from its previous session. ([a5e3cfa](https://github.com/andreymyssak/vscode-git-ui/commit/a5e3cfa79bdec438133bb29176fde78c2a3fc1a1))
- Refresh affected repositories independently and reduce traffic while typing commit messages.
- Cancel stalled background reads and coalesce recovery scans while preserving Git write and cleanup safety.
- Add the native `Git UI: Show Output` command for private operation diagnostics and draft storage failures.

## [0.4.1](https://github.com/andreymyssak/vscode-git-ui/compare/v0.4.0...v0.4.1) (2026-10-15)

### Bug Fixes

- show Git action progress and refresh Log and Changes promptly ([f57ef3b](https://github.com/andreymyssak/vscode-git-ui/commit/f57ef3ba8f07bdd849d767db75c9aa59359ed138))
- **source-control:** preserve focus in native Git pickers ([7918a71](https://github.com/andreymyssak/vscode-git-ui/commit/7918a71fcb023900cc40bc3e136505ee808abb26))

## [0.4.0](https://github.com/andreymyssak/vscode-git-ui/compare/v0.3.2...v0.4.0) (2026-10-14)

### Features

- add Pull, Push, Fetch, Branch, and Tags actions to Git UI Changes with separate branch creation and checkout ([df24728](https://github.com/andreymyssak/vscode-git-ui/commit/df24728e2d05a1e8479795f7f8187ffa844932e5))
- **log:** cherry-pick or revert selected files from commit history ([d6aebd4](https://github.com/andreymyssak/vscode-git-ui/commit/d6aebd4942b4140548da829a8229e2cb09527493))
- **source-control:** stage files, resolve conflicts, move files to Trash, and abort operations ([7d1507d](https://github.com/andreymyssak/vscode-git-ui/commit/7d1507d3e272102a1a9c12ac078de31e21b79389))

### Bug Fixes

- **branches:** explain broken worktrees when Update cannot safely check branch use ([f932a8f](https://github.com/andreymyssak/vscode-git-ui/commit/f932a8f3c107f871da48635a17f5f942c6b38d5e))
- **log:** remove empty graph spacing while keeping Author and Date aligned ([221e806](https://github.com/andreymyssak/vscode-git-ui/commit/221e8066669f58797facc8bf6262a21d058a66a5))
- **source-control:** keep actions disabled until the latest status refresh finishes ([c986df0](https://github.com/andreymyssak/vscode-git-ui/commit/c986df0de1af6e2a80498a4637470bf0f450aedd))
- **source-control:** wait for toolbar updates before opening native Git pickers ([c93ce04](https://github.com/andreymyssak/vscode-git-ui/commit/c93ce04242402b98ee69e170e1b6886bea7295d7))

## [0.3.2](https://github.com/andreymyssak/vscode-git-ui/compare/v0.3.1...v0.3.2) (2026-10-13)

### Bug Fixes

- **accessibility:** expose commit positions and honor VS Code Reduce Motion ([8d7ced3](https://github.com/andreymyssak/vscode-git-ui/commit/8d7ced3e0ff58488404e85d6ce131690fbe35692))
- **compatibility:** support VS Code 1.111 and later 1.x releases ([cb419c5](https://github.com/andreymyssak/vscode-git-ui/commit/cb419c5b1f40ba7758fbbeb68ea41247582ce79a))
- **git:** open repositories with trailing whitespace in folder names ([b3f08e9](https://github.com/andreymyssak/vscode-git-ui/commit/b3f08e9d7616427d4e82fe01ceb9b84e7f6f1cef))

### Performance Improvements

- **log:** coalesce repository changes to keep history refreshes responsive ([6254481](https://github.com/andreymyssak/vscode-git-ui/commit/62544814916f3bc447b41ae4cc15329653f158ff))

## [0.3.1](https://github.com/andreymyssak/vscode-git-ui/compare/v0.3.0...v0.3.1) (2026-10-12)

### Bug Fixes

- **blame:** open line commits with mouse clicks on dates and authors ([198d109](https://github.com/andreymyssak/vscode-git-ui/commit/198d109071c1170a574d50ae3256bcfde88bf56e))
- **blame:** preserve file encodings and keep annotations with their editor tabs ([c56653b](https://github.com/andreymyssak/vscode-git-ui/commit/c56653b919dc91901f8986428dab554167a49cd9))
- **branches:** keep horizontally scrolled names visible while filtering ([f4bbab1](https://github.com/andreymyssak/vscode-git-ui/commit/f4bbab1f775620cae105c9c80ae3e22fcd86dc76))
- **git:** order writes across linked worktrees and cancel abandoned action checks ([7efd073](https://github.com/andreymyssak/vscode-git-ui/commit/7efd0736b5703b931e9163518e98aa855051e2b0))
- **log:** retry failed history pages and reuse repeated changed-file comparisons ([0e0aabc](https://github.com/andreymyssak/vscode-git-ui/commit/0e0aabc99eccceaf42947cb595c0e2978f727590))

### Performance Improvements

- **log:** keep large histories responsive when older commits cannot be edited ([878494b](https://github.com/andreymyssak/vscode-git-ui/commit/878494b0a5b25707fe3055bc27f60c733cb96e76))

## [0.3.0](https://github.com/andreymyssak/vscode-git-ui/compare/v0.2.0...v0.3.0) (2026-10-11)

### Features

- add Git Blame annotations in the editor with authors, dates, and links to commits and changed files ([8e13cc7](https://github.com/andreymyssak/vscode-git-ui/commit/8e13cc7f21aaba3c22f5cf1cc1030dd54df31eda))

## [0.2.0](https://github.com/andreymyssak/vscode-git-ui/compare/v0.1.3...v0.2.0) (2026-10-11)

### Features

- Add Git UI Changes with file checkboxes, an inline commit editor, and browsable stashes ([a335286](https://github.com/andreymyssak/vscode-git-ui/commit/a335286bb43bfdc9cc11d357bef1e4d1de7b2e30)).

## [0.1.3](https://github.com/andreymyssak/vscode-git-ui/compare/v0.1.2...v0.1.3) (2026-10-10)

### Bug Fixes

- Complete the Git UI rename across commands and file comparisons ([ecb6607](https://github.com/andreymyssak/vscode-git-ui/commit/ecb6607793dbe7c9b1abe3ae7cbb8d3493389dba)).

## [0.1.2](https://github.com/andreymyssak/vscode-git-ui/compare/v0.1.1...v0.1.2) (2026-10-10)

### Bug Fixes

- Rename Git Native UI to Git UI and change the Marketplace identifier to `andreymyssak.git-ui-native` ([7c1281b](https://github.com/andreymyssak/vscode-git-ui/commit/7c1281b00d079575d91a9e3e39c85658a061c341)).

## [0.1.1](https://github.com/andreymyssak/vscode-git-ui/compare/v0.1.0...v0.1.1) (2026-10-10)

### Bug Fixes

- Fix publishing maintenance releases that have no changelog entries ([bb812c7](https://github.com/andreymyssak/vscode-git-ui/commit/bb812c7b1583bf4ebd7be2c3c03217e1f4a86e91)).

## 0.1.0 (2026-10-09)

Initial public release.

- Browse Git history with a themed commit graph and text, author, and date filters.
- Inspect changed files and merge parents, with comparisons in VS Code's native diff editor.
- Create, switch, rename, merge, and rebase branches, and restore accidentally deleted branches.
- Cherry-pick eligible commits, edit their messages, squash them, or drop them.
- Create, open, and remove Git worktrees.
