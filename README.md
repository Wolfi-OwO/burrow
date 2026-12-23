<div align="center">

# burrow — Private File Drive with Automatic Sorting

**Store any file, find it again, and let a self-hosted AI file it for you.**
Upload pictures, documents, spreadsheets, archives or whole folders; burrow sorts them into a category tree you define, previews almost everything in the browser, and shares what you choose by link.

**[burrow.woofi-developments.at](https://burrow.woofi-developments.at)** — a private instance, sign-in required

[![CI](https://github.com/Wolfi-OwO/burrow/actions/workflows/ci.yml/badge.svg)](https://github.com/Wolfi-OwO/burrow/actions/workflows/ci.yml)
[![Security](https://github.com/Wolfi-OwO/burrow/actions/workflows/security.yml/badge.svg)](https://github.com/Wolfi-OwO/burrow/actions/workflows/security.yml)
[![Container scan (Trivy)](https://github.com/Wolfi-OwO/burrow/actions/workflows/container-scan.yml/badge.svg)](https://github.com/Wolfi-OwO/burrow/actions/workflows/container-scan.yml)
[![Lint](https://github.com/Wolfi-OwO/burrow/actions/workflows/lint.yml/badge.svg)](https://github.com/Wolfi-OwO/burrow/actions/workflows/lint.yml)
[![Release](https://img.shields.io/github/v/release/Wolfi-OwO/burrow?label=release&color=blue)](https://github.com/Wolfi-OwO/burrow/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![codecov](https://codecov.io/gh/Wolfi-OwO/burrow/graph/badge.svg)](https://codecov.io/gh/Wolfi-OwO/burrow)
![Visitors](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/Wolfi-OwO/Wolfi-OwO/main/traffic/badges/burrow.json)

[![Open issues](https://img.shields.io/github/issues/Wolfi-OwO/burrow)](https://github.com/Wolfi-OwO/burrow/issues)
[![Contributors](https://img.shields.io/github/contributors/Wolfi-OwO/burrow)](https://github.com/Wolfi-OwO/burrow/graphs/contributors)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![Last commit](https://img.shields.io/github/last-commit/Wolfi-OwO/burrow)](https://github.com/Wolfi-OwO/burrow/commits/main)

![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-646cff?logo=vite&logoColor=white)
![Node](https://img.shields.io/badge/Node-%E2%89%A522-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-4-000000?logo=express&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![pgvector](https://img.shields.io/badge/pgvector-embeddings-4169E1?logo=postgresql&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![ONNX Runtime](https://img.shields.io/badge/ONNX_Runtime-inference-000000?logo=onnx&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-per_service-2496ED?logo=docker&logoColor=white)

</div>

![burrow in action: browsing the drive, opening a presentation and a spreadsheet in the viewer, the review queue, duplicates and shared links](docs/demo/burrow-demo.gif)

<div align="center"><sub>A 20-second tour of the drive, the in-browser viewer, review, duplicates and shared links, recorded from the prototype with sample data.<br/>Also available as <a href="docs/demo/burrow-demo.mp4">full-resolution video</a> (60 fps).</sub></div>

## Try the sorter

![The sorter demo before a run: seven pictures waiting, five folders, every count at zero](docs/screenshots/sorter-before.png)

![After Sort now: confident matches filed with their scores, the doubtful one waiting in Review](docs/screenshots/sorter-after.png)

![Burrow's sorter demo: sort the pictures, add two more, watch where they go](docs/demo/sorter-demo.gif)

<div align="center"><sub>The public demo at <code>/demo</code> on a running install, recorded from the live site. The scores are made up so the decision can be watched; the real sorter works the same way.<br/>Also available as <a href="docs/demo/sorter-demo.mp4">full-resolution video</a>.</sub></div>

## Features

### Drive

![Drive — files as cards with a coloured type icon, filter chips per kind, a folder tree on the left](docs/screenshots/drive.png)

- **Upload anything**: drop files or a whole `.zip`; zips (even nested ones) are unpacked on the server into the folder you are in. Files from 48 MB up are sent in 16 MB pieces, eight at a time, each retried on its own, so a multi-gigabyte upload survives a flaky line, and picks up where it stopped when you try again. The panel in the corner, which keeps running while you browse other pages, shows the speed and a live countdown of the time left. A server can also announce an HTTP/1.1-only upload address, which roughly doubles the speed on a slow uplink (see `organizational/deploy/README.md`).
- **Assistant chat**: tell it how your pictures should be organised. It makes the folders and teaches the sorter your own words for what a folder holds, with a small language model (Qwen2.5 3B) that runs on your own server; nothing is sent to a third party. Needs `LLM_SERVICE_URL`; without it the page says so and everything else works.
- **Import from a link**: paste a direct download link and the server fetches the file itself, so your own upload speed does not matter. Links to private or internal addresses are refused.
- **A tree you define**: categories of any depth, drag and drop, atomic subtree moves (Postgres `ltree`).
- **A date line per folder**: every folder can be shown by day, month or year, newest first, like the photo apps on a phone, with sticky date headings and a line at the edge to jump to a period. A photo's date is when it was taken (EXIF), else the day it was uploaded.

![A folder by month, with the date line on the right](docs/screenshots/timeline.png)

- **Filters and search**: one chip per kind of file (pictures, documents, spreadsheets, presentations, code, routes, archives), ranked name search that also matches the recognised place of a photo.
- **Content-addressed storage**: identical bytes are stored once, however often they are uploaded.
- File names are tidied on the way in (`Report%20(1).pptx` becomes `Report (1).pptx`).

### Viewer

![Presentation preview — thumbnail strip, the chosen slide drawn with its text, colours and shapes](docs/screenshots/viewer-slides.png)

- Pictures, PDF, Word (`.docx`, legacy `.doc`), Excel (`.xlsx`, `.xls`, CSV), PowerPoint (`.pptx`, `.ppt`), OpenDocument, text, source code with syntax highlighting, Markdown, JSON, audio, video and zip listings, all rendered **in the browser**; nothing is uploaded to a third party.
- Routes (`GPX`, `TCX`, `KML`, `GeoJSON`) are drawn as a map with distance, climb, time and an elevation profile, without map tiles.

![Spreadsheet preview — column letters, row numbers, gridlines, a cell box with a formula bar and sheet tabs](docs/screenshots/viewer-spreadsheet.png)

- Presentations open as slides, spreadsheets as a spreadsheet; arrow keys move through slides and then on to the next file.

### Automatic sorting and review

![Review page — the sorter's status, the rating check and files it was not sure about](docs/screenshots/review.png)

- A scheduled job files **pictures by what is in them** (zero-shot OpenCLIP against your own folder names, a dedicated NSFW model for SFW/NSFW branches) and **other files by type** (a folder named `DOCX`, `GPX` or `Documents` takes matching files).
- Anything it is unsure about goes to a **review queue**; it never guesses silently, and a file nothing fits stays in Unsorted.
- "Sort all now" runs in the background with a progress bar and no time limit.
- **Folders that only take their own kind**: a folder called `Word`, `Excel`, `PowerPoint`, `PDF`, `Video` or `Audio` (also `Tabellen`, `Filme`, `Musik` ...) takes only the matching file endings and never a picture; whatever no folder claims goes to one folder you mark as "everything else", or stays unsorted.
- **Filters for every folder**: file endings and kinds, words in the file name, a description plus "look for" and "do not take" phrases for the picture model, and how sure it must be before it files a picture there. "Let the AI look at this folder" proposes the words from the folder's name, its neighbours and the files inside; "Find more like these" lists unsorted pictures that resemble the ones already filed and learns from the ones you pick.
- Photos get a **place guess** (GPS tag plus a landmark and scene guess), searchable.
- It **learns from your corrections**: every picture you file or move by hand is remembered as an example, and a new picture that looks like those goes where you put them, against what the folder name alone suggests ([ADR-0007](organizational/adr/0007-learning-from-corrections.md)).

![Folder filters — file types, what to look for and avoid, and pictures that resemble the folder](docs/screenshots/folder-filters.png)

### Duplicates

![Duplicates page — identical files and the same picture in other sizes, with one-click clean-up](docs/screenshots/duplicates.png)

- Finds identical files and the same picture in other sizes; the copy that is already filed, and the biggest one, is kept by default.
- "Remove all duplicates" runs in the background with a progress bar that survives closing the browser and a server restart; the page updates live as the comparison moves on.

### Sharing

![Shared page — links you made and what other people shared with you](docs/screenshots/shared.png)

- A link to a file, a whole category or your entire drive: open to anyone with it, or only to the accounts you pick; permanent or expiring, revocable at any time. A revoked, expired or unknown link answers the same 404.

### Accounts and security

![Sign-in page — password, GitHub, Microsoft or Google](docs/screenshots/sign-in.png)

- Password (Argon2id) or GitHub, Microsoft and Google sign-in, with revocable sessions; registration is open to everyone and every account is equal.
- A profile with an avatar (taken from your own files if you like), a light and a dark look, thumbnails, live notifications over server-sent events.

<div align="center"><sub>Screenshots are captured from the prototype (<code>prototypes/</code>) at 1440×900 with sample data, so no personal files appear here.</sub></div>

## Why it is built this way

- **Two services, one database.** `apps/api` (Node.js, Express, PostgreSQL) owns users, files and the tree. `apps/vision` (Python, FastAPI, ONNX Runtime) owns inference only: it receives a picture, returns scores and keeps nothing, with no database and no internet route. A bug or a bad dependency in the inference stack has no path to user data. See [ADR-0001](organizational/adr/0001-api-vision-split.md).
- **The model has to be self-hosted.** Sorting private pictures, including adult content, into their own branch is a stated goal, and every mainstream cloud vision API forbids classifying that. So there is no cloud option, only a model on my own server.
- **Zero-shot, against your own words.** Categories are whatever you name them, so the sorter scores each picture against your folder names under several phrasings (the name, "&lt;name&gt; artwork", "an illustration of &lt;name&gt;", plus aliases) and sums them. Scoring the bare name alone lost drawn artwork to a competing "a screenshot" label before this.
- **Ratings come from a dedicated model, not from labels.** A level whose folders are SFW and NSFW is decided by the NSFW classifier's score, because zero-shot labels are unreliable for it.
- **A file is stored once.** Storage is content-addressed on the VPS disk, with a nightly encrypted offsite backup ([ADR-0002](organizational/adr/0002-storage-layout.md), [ADR-0006](organizational/adr/0006-local-store-encrypted-offsite-backup.md)).
- **Big uploads are pieces.** A single 7 GB request cannot be retried; 16 MB pieces can, and the server writes them straight into place, so finishing takes seconds. Asking again for the same file (name, size, last-modified time) returns the unfinished session and the pieces it already has, so only the rest is sent.
- **A link is fetched by the server, so the address it reaches is the security question.** `apps/api/src/lib/safe-fetch.ts` allows only http and https on ports 80 and 443, resolves the host itself and refuses the link unless every address is public, connects to that checked address (so the name cannot change in between), and checks every redirect again. Size, stall and parallel-import limits bound what one link costs.
- Every decision has an ADR in [`organizational/adr/`](organizational/adr/).

## Tech stack

| Component     | Stack                                                                      |
| ------------- | -------------------------------------------------------------------------- |
| Frontend      | React 19, Vite, TypeScript, TanStack Query                                 |
| API server    | Node.js, TypeScript, Express 4, PostgreSQL 16, zod                         |
| Vision server | Python, FastAPI, ONNX Runtime (self-hosted OpenCLIP and an NSFW model)     |
| Database      | PostgreSQL 16 — `ltree` for the category tree, `pgvector` for embeddings   |
| Previews      | mammoth, SheetJS, read-excel-file, fflate, highlight.js, marked, DOMPurify |
| Infra         | Docker per service, Caddy in front, GitHub Actions for CI and release      |

## Getting started

### Prerequisites

- **Docker** with Compose, about 2 GB of downloads and a few minutes for the first build (it exports the ONNX models once)
- For development without Docker: **Node.js ≥ 22**, **Python 3.11**, and PostgreSQL 16 with the `pgvector` extension

### Run it with Docker

```bash
cp .env.example .env      # set JWT_SECRET (openssl rand -base64 48)
docker compose up --build
```

Then open <http://localhost:8080> and create an account. Registration is open to everyone and every account is equal.

### Run it for development

```bash
npm ci
npm run database:migrate -w apps/api     # needs DATABASE_URL, see .env.example
npm run dev -w apps/api                  # :8080
npm run dev -w apps/frontend             # :5173, proxies /api to :8080
cd apps/vision && pip install -r requirements-export.txt && python scripts/export_models.py
```

## Project structure

```text
apps/api/                     Application server: Express, Postgres, scheduler, SSE
apps/vision/                  AI service: FastAPI, ONNX Runtime, no database
apps/frontend/                Web client: React, Vite
prototypes/                   Clickable prototype with a mocked API
mockups/, wireframes/         Static design stages
e2e/                          End-to-end smoke test against a running stack
organizational/adr/           Architecture decision records
organizational/requirements/  Functional requirements
organizational/deploy/        VPS runbook, deploy and backup scripts
docs/                         Screenshots and the demo clip
```

## Testing & quality

| Check            | What it covers                                                         | Where it runs |
| ---------------- | ---------------------------------------------------------------------- | ------------- |
| API tests        | 100 tests against a real PostgreSQL with pgvector; about 91 % of lines | CI, locally   |
| Vision tests     | 17 tests with real model inference; about 98 % of lines                | CI, locally   |
| End-to-end smoke | the built images started with Compose, then a user flow                | CI            |
| Lint and types   | ESLint, Prettier, `tsc -b`, markdownlint                               | CI, locally   |
| Security scans   | gitleaks, Trivy, CodeQL                                                | CI            |

```bash
npm test -w apps/api               # needs DATABASE_URL, a Postgres with pgvector
npm run test:coverage -w apps/api  # same, with a coverage report in apps/api/coverage
cd apps/vision && python -m pytest --cov=app
node --test e2e/smoke.test.mjs     # against a running stack, BASE_URL=http://localhost:8080
```

Coverage is uploaded to [Codecov](https://codecov.io/gh/Wolfi-OwO/burrow) from CI.

## CI/CD — GitHub Actions

| Workflow                                         | Trigger                    | What it does                                                                                                                  |
| ------------------------------------------------ | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [`ci.yml`](.github/workflows/ci.yml)             | push, pull request         | repository hygiene, lint, format, types, tests with coverage, vision tests, end-to-end smoke, only for the parts that changed |
| [`security.yml`](.github/workflows/security.yml) | push, pull request, weekly | gitleaks, Trivy, CodeQL                                                                                                       |
| [`release.yml`](.github/workflows/release.yml)   | GitHub release             | plan, build the web image (and the vision image on request), deploy behind an approval                                        |

A release builds an image named after a hash of the code it contains, so an unchanged service is not rebuilt, and the deploy waits for one approval in the `production` environment. Details: [`organizational/deploy/README.md`](organizational/deploy/README.md).

## Documentation

| Document                                                                     | What it covers                                 |
| ---------------------------------------------------------------------------- | ---------------------------------------------- |
| [`organizational/adr/`](organizational/adr/)                                 | architecture decisions, ADR-0001 to 0006       |
| [`organizational/requirements/`](organizational/requirements/)               | functional requirements, FR-001 onwards        |
| [`organizational/deploy/README.md`](organizational/deploy/README.md)         | VPS runbook, deploy, backups                   |
| [`organizational/release-checklist.md`](organizational/release-checklist.md) | what to check before a release                 |
| [`CHANGELOG.md`](CHANGELOG.md)                                               | what changed in each version                   |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`SECURITY.md`](SECURITY.md)          | ground rules and how to report a vulnerability |
| [Impressum](IMPRESSUM.md) · [Privacy](PRIVACY.md) · [Terms](TERMS_OF_USE.md) | legal pages, also served by the app            |

## License

[MIT](LICENSE)
