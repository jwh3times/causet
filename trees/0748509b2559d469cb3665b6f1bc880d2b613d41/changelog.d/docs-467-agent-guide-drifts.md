### Changed

- **Three agent-guide statements match the tree again.** `docs/agents/landing.md` says `cst commit`
  takes its message only from `-m` (there is no `-F`), rather than taking no other flag.
  `docs/agents/local-runs.md` names Node 24 images, the supported floor, for Linux evidence from
  Windows: `node:24-alpine3.22` ships no Git, and `apk add git`, run as root, gives Git 2.49.
  From the Windows checkout, a work branch now pushes the notes first and then
  `cst push --no-records -u origin <branch>`, the same order as `main` and as `cst push` itself
  uses. `landing.md`, the `git push` refusal in `docs/agents/guard.md` and the wiki's
  Human-action-19 step 3 all say so.
