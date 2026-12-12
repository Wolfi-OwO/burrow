# Multi-user audit, 2026-12-12

Done from the repository and the production server with read access, not as an outside penetration test. "Verified"
means I read the code or ran the check; everything else is marked as an assumption. No credentials appear here.

## Verdict

Burrow is multi-user in its data model (every user-owned table carries `user_id`, repositories filter by it, shares are
checked for their owner in the service) but was single-tenant in its operations. Three real problems were found in this
audit and fixed in the same pass; the rest is open work, listed below.

## Verified

- **Data access.** A scan of every SQL statement in `apps/api/src/repository/` for the user-owned tables found only
  statements that work by an id the caller already proved to own, plus internal jobs (duplicate checking, the scheduler, the
  path column of a folder tree, the blob reference count). Share updates and deletes take only an id, and
  `share-service.ts` checks the owner (`owned(ownerId, id)`) before calling them.
- **The sorter's inputs are per account**: folders, rules, hints, taught examples and refused suggestions are queried
  by `userId` (`classification-service.ts`, `fileRepository.nearestExamples`, `nearestRejections`).
- **AI stays local.** The picture model (OpenCLIP, ONNX), the explicit-content model and the language model
  (llama.cpp) all run in the containers on the VPS; no request goes to an outside AI service. Explicit-content scoring
  only runs for accounts that opted in. Azure holds encrypted backups only (West Europe).
- **Hosting.** One Contabo VPS (12 GB RAM, 200 GB disk of which about 100 GB is allocated and 47 GB used), a 250 GB EU
  object bucket for files, a 2 GB local cache, Postgres with pgvector, Caddy in front, deploys through GitHub Actions
  with a manual approval. Backups and a restore rehearsal were done earlier (see the backup note in the project memory).

## Found and fixed

1. **One sorter for the whole server.** "Sort now", its progress bar, the backlog and the "look again" count were global:
   one person's run sorted everyone's files, showed its bar to everybody, and blocked everyone else. Now a line with
   one account at a time (`sort_runs`, migration 0024), 150 files per turn, fair rotation, one worker (so memory is
   bounded however many people ask), the bar only during the person's own turn.
2. **A restart loop.** The API container had 512 MB; a long sort run reached 433 MB, was killed, resumed on every start
   and was killed again, which took the site down. Limit now 1 GB, a resume starts 30 seconds after start-up, and a turn
   that was started three times without ending is dropped.
3. **A side channel between accounts.** The upload answer said `deduplicated: true` when the bytes existed under any
   account, so one person could test whether another stores a given file. It now answers from the person's own files.

## Open

| Area       | Finding                                                                                                                                                                                                        | Severity | Fix                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------- |
| Isolation  | Blobs are stored once for all accounts (content addressed). Deleting one account's file must not remove bytes another account uses; the reference count covers it, but account deletion was not re-tested here | medium   | test the delete path with two accounts holding the same bytes                 |
| Isolation  | No automated cross-account test for every route; only some routes have one                                                                                                                                     | medium   | one test that walks every route with a second account's token and expects 404 |
| Limits     | Thumbnails are exempt from the rate limiter; "Sort now" was unlimited per person before the line                                                                                                               | low      | the line fixes the second; keep the first                                     |
| Limits     | Admins have no storage limit                                                                                                                                                                                   | low      | decision                                                                      |
| Scale      | One API replica, one worker for sorting, one VPS: at roughly 10 accounts with 5,000 pictures each the sorter queue is hours long (assumption: about 1 picture per second on this CPU)                          | medium   | measure, then a second vision worker or a faster model                        |
| Scale      | About 107 GB of the 200 GB disk is unallocated                                                                                                                                                                 | low      | grow the partition                                                            |
| Operations | Image pulls from GitHub over IPv6 reset the connection mid-download and failed a deploy four times in a row                                                                                                    | medium   | prefer IPv4 for the pull or retry with a longer wait                          |
| Privacy    | Account deletion, export and the privacy text were not compared with the code in this pass                                                                                                                     | unknown  | separate review                                                               |
| Security   | XSS, CSRF, upload validation and dependency scanning were not tested here beyond what the CI already runs                                                                                                      | unknown  | a real test with two accounts against a staging copy                          |

## Scores (my judgement, from the evidence above)

Multi-user readiness 62 / Data isolation 78 / Security 70 (partly untested) / Hosting 55 (single host) /
Scalability 45 / GDPR readiness unknown (not reviewed) / Maintainability 75 / UI and UX 70 / Overall production
readiness for a small closed group 65, for open sign-up 40.
