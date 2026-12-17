# Stephen’s Railway rental candidate

## Integration evidence

- Began from a clean separate worktree at reviewed staging d21987779981a3b6b4cd6020bd655ea1b3d837c4. Git reported 0 left and 5 right. A fast-forward to ea7ca2af82c0e244c98456fe910268d9bbbef356 created exactly Eugene’s tree on feature/stephen/railway-rental-stabilization. The initial worktree at 77aae95 and the excluded photo checkout at b101a5019e56193e21bc1de05edebfe394b9f633 were clean. That separate photo commit is outside the history.
- Read-only deployment metadata matched d219877 on the original service and ea7ca2a on the second. Neither hosted site is a test target. No hosted config, data, deployment, role or shared migration changes.
- Reviewed 0a78691 and 7539f7e together. The separate preview configuration was added then removed. The repository Railway predeploy is still primary-oriented. Never copy that provisioning step to the second service.
- 16914e0 routes media and recovery only from the exact preview service and origin. The primary handles its own uploads and recovery. Local fixtures cover sessions, partial media, redirect refusal, missing storage, local form rendering and absence of self-proxying. No mail was sent.
- af5c843 added listing reports, station lookup changes and page and login input guards. ea7ca2a delays a first return decision at the application layer while the original SQL still permits it after 30 minutes. This distinction matters for a shared database.
- Checked AGENTS.md, the 14-stage roadmap, browser acceptance closure, rental custody and founder-decision records, staging trust, wallet, mobile and mail notes, package scripts, both Actions workflows, and the actual staging installers. Preserve the distinct approval paths and private evidence. No centralized approval for changing a shared procedure or role follows from this candidate.

## Regression evidence

[Job 151898829199](https://github.com/bubbl3gum-jpg/lend-ya/actions/runs/49358511148/job/151898829199) passed the disputed-state checks including the persisted row before failing at the initial settle inside reopen. The document was complete. A non-prefetch RSC for the same path had started about 55 ms after navigation start. The logs cannot identify which participant issued it or prove the exact network ordering.

Both baseline helpers failed the same two isolated event replays. A refresh can start after a reload request but before the old page goes away. With no terminal event, that stream remained pending forever. Conversely, a failed navigation could prematurely clear a live stream. Track the replacement document response and retire previous streams only on its main-frame commit. Preserve current requests on ordinary history changes and aborted loads. No retry, extra sleep, change to the 30-second limit, app mutation or assertion removal.

The job used Node 24.19.0, Next 16.4.5 and Playwright test 1.64.0. Used the same Node and lockfile here with PostgreSQL 17.12, loopback-only, random credentials, fresh owned databases, isolated uploads, fake camera and Chromium 154.0.8037.57. The environment denied Playwright's Chrome 156.0.8078.4 download (HTTP 403). This is a Linux test with the installed browser. A locked-browser CI run is still needed.

Checkpoint before rental changes

- On d219877, the full browser test reproduced a complete document with an orphaned booking RSC, this time on line 642 after authorized closure. The dispute POST returned 201, a direct unauthorized resolution returned 403 and the founder decision requests returned 200. Two subtests passed, the dispute subtest failed, and the parent time budget ran out during the remaining tests. On ea7ca2a without the fix, all seven tests passed. This is intermittent in the browser.
- With the observer change both event replays and the actual two-party dispute and Admin subtest passed, including database assertions and both reopenings. Baseline verdict is a test synchronization defect. No evidence of a lost dispute. The exact timing of Chromium's missing terminal event remains uncertain.
- Initial independent Admin, moderation and MVP runs under concurrent load failed on user detail, login and report confirmation respectively. The first two had slow cold compilation. Checking each separately. An initial unit subprocess also lacked writable temporary space. The targeted observer, origin and email run passed 19/19 with writable test storage. Initial staging and wallet tests passed 25/25.
