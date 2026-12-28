# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/) once a
first release is cut.

## [Unreleased]

### Added

- A link for anyone can be allowed to add files and rename or move them, never delete; it needs an end date and has its own upload allowance.
- Sharing with named people has three ticks per person (add files, rename and move, delete); on the shared page they can then do that, and the Shared page lists what they changed.
- Shared editing, server side: a folder or the whole drive shared with named people can let each of them add, organise or delete, off unless switched on, with a list of who changed what (`/api/s/<token>/drive`, `GET /api/shares/activity`).
- Files can be copied into another folder, not only moved (`POST /api/files/copy`); the content is stored once. The assistant copies too ("copy the beach photos into Trips").
- The assistant answers questions about what pictures show ("how many pictures include chats?"), lists them, and moves or deletes them after your yes, also by date and in several steps. It also answers about storage, file types, places and shared links.
- Database indexes for every reference and for the file lists.
- A share link pasted into a chat shows its name and a picture from the shared file or folder. Only links anyone may open do this; whole-drive links keep the standard picture.
- Several files can be deleted at once: a Select button in the drive (under More on a phone), a Delete button in the selection bar and the Delete key, with a question first (`POST /api/files/delete`).
- The assistant can delete pictures by what they show ("delete the screenshots with chat messages"). It lists every match, you untick what should stay, and only the button deletes them; a typed "yes" does not. Before, it could answer such a request by removing the folder.
- Uploads go through a queue that survives restarts: each file is stored, previewed, tagged and sorted one step at a time, a failed step is tried again after a growing pause, and the upload tray shows where every file stands.
- A separate worker process (`burrow-worker`) can do that work outside the web server.
- A guided tour for new accounts: it lights the part of the page it talks about, shows how far along it is, has Back and Next, and moves on by itself when the person adds a file or makes a folder. It offers itself once on the first visit and can be started again from the account menu ("Take the tour").
- The sorter takes the day a picture was taken into account: when nearly all of the pictures you filed from one day sit in one folder (at least three, 80 %), a new picture of that day gets a few extra votes for it, so an outing ends up in one folder even when a mountain top and a lunch table look nothing alike. A day spread over several folders says nothing.
- Every folder can have its own filters (`GET/PUT/DELETE /api/categories/:id/rule`): file endings and kinds that may enter (strict by default, pictures only when pictures are among them), words in the file name, a description with "look for" and "do not take" phrases for the picture model, a confidence bar of its own, and one "everything else" folder per account. A folder named after an office program or a kind of file (`Word`, `Excel`, `PowerPoint`, `PDF`, `Video`, `Audio`, and their German names) is limited to its own file endings without any setup.
- "Let the AI look at this folder" (`POST /api/categories/:id/analyse`) proposes a rule from the folder, its neighbours and the names of its files, and "Find more like these" (`GET/POST /api/categories/:id/similar`) lists unsorted pictures that resemble the ones filed there and files the chosen ones as examples.
- A folder can be shown by day, month or year (`GET /api/categories/:id/timeline`), newest first, with sticky date headings and a date line at the edge, dated by when the photo was taken and else when it was uploaded.
- A Getting started checklist on the drive page that ticks itself from what is in the drive, and skeleton placeholders shaped like the files, search results, review list and shares while they load.
- An Export all button on the drive page downloads every file as one zip, filed in your folders, with the file list. The browser downloads it itself through a one-minute link, so a large drive streams to disk instead of filling the page's memory; the profile page's data download uses the same link.
- The assistant's answers are drawn, not run together: folder trees as a connected tree with counts, step chains (`A -> B -> C`) as linked boxes, and bulleted lists as nested lists. "Which categories do I have?" (and the German "welche Ordner habe ich") is answered from the database as a tree. Replies may be up to 900 characters.
- Duplicate detection looks at content, not names: a text saved with other line endings, a BOM or trailing blanks, and a Word, Excel, PowerPoint, OpenDocument, EPUB or zip file saved again (only timestamps and `docProps` differ) now count as exact copies. Files stored earlier get their content key in the background.
- The assistant keeps answering when you leave its page, and a notice in the bottom-right corner tells you when the answer is ready. A page opened mid-answer shows it as thinking.
- The sorter never files a picture into a video, audio, media, archive or route folder (or one named after such an extension), whatever the picture model makes of the folder name.
- `GET /api/info` answers name, version, revision, build date and repository URL, the same shape every app of the stack answers (`/api/version` stays and returns the same). The build date is now stamped into the image, where it was empty before.
- The live dot in the bottom bar pulses with the same slow animation as in the other apps.
- Passkeys (WebAuthn): an account can add passkeys on the profile page and sign in with one from the sign-in page, without a username or a password. Up to ten per account; password sign-in stays.
- The page no longer sends the password. It sends a PBKDF2 proof derived from it, and the server stores an Argon2id hash of that proof. An account created before moves to the new scheme on its next password sign-in (the page sends the typed password once for it, then never again). Rolling back to an older release after that would not accept the account's password; sign in with a passkey or an OIDC provider, or reset it.

### Changed

- An empty shared folder says so instead of showing a blank page.
- Choosing a profile picture from the drive is a new dialog: search by part of the name, pick a folder, see the round result before using it, and load more.
- Duplicates are reported only within one folder, so a picture filed in two folders stays in both. A switch on the Duplicates page compares across folders.
- A shared drive opens with its folders first, like a shared folder, instead of one long list of every file.
- Deleting many files no longer keeps you waiting in the dialog: a message says it is running and another when it is done.
- The delete question shows the pictures that go instead of their file names. Folders are picked for deleting with a small tick in the sidebar, or Ctrl-click, instead of large checkboxes.
- A release deploys production only. Staging gets each commit on main once its tests pass.
- A large upload needs about a third of the memory it did (630 MB to 229 MB for 1 GB): it is sent to the bucket in smaller parts, still encrypted by the server, and the request no longer waits for it.
- On a phone a long file name no longer pushes the rows of the upload tray past its edge.
- A server with its own compose file has to add the `burrow-worker` service and `JOBS_WORKER=external`; without them the web server does the work itself.
- A new sign-in page: one column with the logo in the corner and, on wide screens, the burrow's rooms on both sides, with tunnels that light up once the form can be sent. Passkey, GitHub, Microsoft and Google share one row, and phones show everything on one screen.
- Dialogs, menus, the details panel and the picture viewer now open and close with a short movement, and the demo shows each picture travelling into its folder. Reduced-motion settings turn this off.
- Removed the small labels above page titles; dates in file details are shorter.
- The phone layout is new: categories open as a sheet from the bottom that drills level by level, the folder name in the heading opens it, subfolders sit on the page, and "More" is a sheet with one row per action.
- Short entrances for thumbnails, toasts and the selection bar, switched off by reduced motion.
- Folder ids, chat message ids, folder hints and login identities are UUIDs now, like files, shares and accounts. A counting id (31, 32, ...) told a stranger how many folders exist. Migration `0025_category_uuid_ids.sql` moves every reference over in one transaction and rebuilds the folder tree paths; chat cards that named a folder follow it. Addresses with the old number (`?c=31`) open the drive without a folder instead of an error. The folder list keeps its order by creation time, and a tie between two folders that both claim a file goes to the first name alphabetically instead of the lower id.

### Fixed

- Uploading hundreds of pictures no longer ends in "Too many requests": the page asks about them in one request, uploads do not use up the general limit, and an upload that has to wait continues by itself.
- Picture search stopped after about forty matches.
- The Months timeline no longer jumps or marks the wrong month.
- Burrow now gives way to the other applications on its server when the processor is busy.
- A web copy that is removed now finishes running uploads and downloads instead of cutting them off after 10 seconds (up to 2 hours on scale-down, 4 minutes on a deploy).
- A picture's small preview is made before the original is stored, so it is there as soon as the file shows up.
- Saving a file no longer waits behind other files being previewed and sorted, several files are worked on at once, and very big pictures wait in a line of their own.
- Pictures over 25 MB are sorted now: the vision service refused them and the queue retried until it gave up.
- Many accounts starting large uploads at once can no longer fill the disk: space promised to unfinished uploads is counted for everyone, not only for the account that asks.
- Burrow stays up when the database restarts instead of crashing and starting again.
- Pages ask the database far less: the sign-in check is remembered for a few seconds, and signing out or disabling an account still takes effect at once on every server.
- Pages stay quick with hundreds of people at once: queries are planned once per database connection instead of on every request.
- A zip sent in pieces now unpacks. Its folder was removed while it was being read, so large zips produced no files and no error.
- An upload can always be finished: if a server stops during the last step, asking again completes it, and the page asks again by itself.
- Unpacking and link imports are written down and carried on by another server if theirs stops; the page can ask how a job ended, and failures are logged.
- A zip that does not fit in the account now says so instead of reporting success with no files.
- Many large uploads finishing at the same moment can no longer stall a server.
- A stopping server now says it is leaving, finishes what it is doing and ends open event streams before it exits.
- On 4K and 8K screens the sign-in card, the footer and fixed-width controls grow with the screen.
- Warning chips and filter counts have readable contrast, and the sidebar's fold arrows are large enough to press.
- The upload panel no longer covers the tab bar on phones.
- Very large screens (4K, ultrawide) show larger text and wider columns, and no label is smaller than 12px.
- A phone held sideways gets a one-row tab bar, and the account menu scrolls instead of running off the screen.
- On a phone the open folder has one search box instead of two, so the files start higher.
- The Review page no longer asks phones to shift-click, and shows how sure the sorter is beside its guess.
- Clicking a folder in the desktop sidebar no longer opens "Move": the six row buttons that covered the name are now one menu.
- Search results no longer run off a phone screen, and the search page has its own search box.
- The sidebar no longer marks "Everything" on pages that are not the drive.
- The Delete button is readable in the dark look.
- On a phone, the bar for ticked files sits at the bottom and no longer mentions a sidebar that is not there.
- The guided tour now walks you into the new-folder dialog and asks for a name, instead of dimming it; Escape there closes only the dialog.
- Tour steps that point at a button or a field have no Next or Skip: using it moves the tour on.
- A photo upload could end the whole API process: the metadata reader left the file open, which Node 24 treats as a fatal error.
- "All" in folder selection on a phone ticks only the folders on screen, so a bulk delete no longer reaches folders nobody saw.
- The "More" menu opened off the left edge of a phone, and "Getting started" pointed to controls a phone does not show.
- The date line shows every year of a folder, so a folder reaching back to 2010 ends at 2010; months fill in where there is room. The pictures scroll in their own pane with no scroll bar drawn, so the page around them stays put, and the wheel does not hand over to the page at the ends. Pressing a year loads down to it with the pane gliding along, then lands on it.
- Pressing a year or month on the date line loads everything down to it (200 files per request) and jumps there at once, then corrects for the layout shifts while pictures load; the smooth scroll used to give up half way on a long folder.
- The date line keeps every month that has files whenever the line is tall enough for all of them (marks that sit too close are pushed apart); only on a short line are crowded months left out.
- The date line loads older files by itself when the end of the page comes into view, so a long folder scrolls on without pressing "Load older".
- The date of a file comes from the name first (`20230115_113854.jpg`, `Screenshot_20260827_105434_App.png`), then from the metadata inside the picture, then from the modified time the device reports for the upload; a date that cannot be right (before 2000, after tomorrow) is skipped. Documents and other files take the date from their name too, not only pictures. `scripts/backfill-photo-dates.mjs` follows the same order for what is stored already. The name is read whichever way it is written: year first (`20230115_113854`, `IMG-20230109-WA0008`, `2023-01-15`), day first (`15.01.2023`), with the month spelled out in English or German (`15 Jan 2023`, `3. Mai 2021`), or as a Unix time (`1710799558`); the running numbers Android gives pictures (`1000010776.jpg`) are not mistaken for one.
- An upload no longer tells you that the same file is already stored when only another account holds it: the bytes are stored once for everybody, but "already existed" is answered from your own files only, so nobody can find out what other people keep.
- Every account has its own place in the sorter. "Sort now", its progress bar, the number of waiting files and the "look at again" count used to belong to the whole server: one person's run sorted everyone's files and showed its bar to everyone. Now the sorter works through a line, one account at a time, 150 files each, then the next account, so it changes from person to person and a person sees the bar only while their own files are being sorted (otherwise "Waiting for your turn"). Pressing the button again, or fifty times at once, joins the run that exists instead of starting another; one worker owns the work, so memory stays the same however many people ask, and new uploads of everyone else keep being sorted between two turns.
- A run that was interrupted by a restart is taken up again 30 seconds after the server is up, not at once, and a turn that was started three times in a row without ever ending (it is what crashes the server) is dropped instead of being resumed on every start. This was the restart loop of 2026-12-12.
- The filter dialog (and every other dialog) no longer jumps back to the top while the sorter's status is fetched: it moved the focus to its first button each time the page behind it redrew.
- A failed save says what was wrong in plain words ("The page sent "categoryId", which the server does not accept here…") instead of "Validation failed.".
- No picture ever got a date or a position: the upload read the metadata after the store had already moved the file away. It is read first now, and a picture without metadata takes the date from its file name (`20260828_222841.jpg`, `Screenshot_20260827_105434_App.png`). `node scripts/backfill-photo-dates.mjs` gives the pictures uploaded earlier theirs; the date line then shows when a picture was taken, not when it was uploaded.
- Saving the filters of a folder that already had filters answered "Validation failed." The editor sent the folder's id back with the rest and the route refused the extra field. The editor no longer sends it, and the route accepts it.
- Pictures in a grid loaded in a long single file: at most 6 were requested at once, a limit set for a rate limit that does not apply to thumbnails. Now 24 at once (measured on the live site: 234 thumbnails took 11 s, never more than 6 open).

## [1.6.1] - 2026-11-24

### Added

- The sorter panel says why files stay in Unsorted after a look: pictures where no folder scored high enough, pictures whose rating has no folder, files that are not pictures and have no folder for their type, or no folders made yet (migration 0017).

### Fixed

- A top-level folder that only holds other folders (a "Private" with everything inside) no longer stops the sorter: its name says nothing about a picture, so no file ever scored high enough and every picture stayed unsorted. The sorter now looks through such folders for a deeper one that fits.

## [1.6.0] - 2026-11-23

### Added

- A public demo at /demo: a small simulation of the sorter with made-up scores, where a visitor can sort a few pictures, move one out of Review and watch similar ones follow. It is in the sitemap and linked from the sign-in page.

### Changed

- The bottom bar uses the same height, 13px type and side padding as the other apps.

### Fixed

- The Assistant page no longer scrolls on arrival, so its heading is not left under the sort progress bar while a sort or duplicate run is on.
- Asking the assistant for a tree of the folders with the number of pictures in each now lists every folder with its count, instead of answering with the count of one folder or the total.
- Pressing Sort now twice no longer sorts the same pictures again: the files the sorter left unsorted are looked at again only after a folder, a hint or an example changed. The sorter panel's "Waiting to be sorted" counts those files too, instead of showing 0.

## [1.5.1] - 2026-11-23

### Added

- Turning down a suggestion in Review (leaving the picture unsorted, or moving it to another folder) teaches the sorter that the suggested folder is wrong for pictures like it, so the same wrong guess is not offered again.
- A "Teach the sorter from this folder" button on every folder turns the pictures already in it into examples, so a folder you have curated by hand guides the sorter at once.

## [1.5.0] - 2026-11-22

### Added

- The sorter learns from what you file by hand. Every picture you move, file or take from review becomes an example, and a new picture that looks like pictures you already filed goes where you put them, even when the folder's name means nothing to the picture model. See ADR-0007.
- Asking the assistant "how many pictures are in review?" (or unsorted, in a folder, or in total, in English or German) is answered from your drive's numbers instead of by the language model.
- "Remove all duplicates" runs in the background with a progress bar on every page. Close the browser and open it again: the bar picks up where it is. A restart of the server carries the run on.

### Changed

- The duplicates page updates by itself as the comparison moves on and as files go, without reloading.

## [1.4.4] - 2026-11-22

### Changed

- The page title now says what burrow is, so a search result or a browser tab shows more than one word.

## [1.4.3] - 2026-11-22

### Fixed

- Search engines no longer see every page as a copy of the home page: the legal pages carry their own canonical address, and the sign-in step, share links and the private drive say `noindex` themselves.

## [1.4.2] - 2026-11-21

### Fixed

- After moving files, the kind counts and the list of unplaced files refresh at once instead of showing the old folder until their cache expired.

### Security

- The lint toolchain now uses a patched `minimatch`.

## [1.4.1] - 2026-11-21

### Security

- Container images no longer ship the npm bundled in the Node base image or an outdated pip, setuptools and wheel, and OS packages are upgraded at build time. A Trivy scan of both images now runs on every change and fails on fixable high or critical findings.

## [1.4.0] - 2026-11-21

### Added

- Caching for the web app. Files under `assets/` carry a content hash in their name, so they are sent with
  `Cache-Control: public, max-age=31536000, immutable` and a returning visitor downloads them once. `index.html` and every
  other static file are sent with `no-cache`: the browser keeps them and revalidates with the ETag, so a deploy shows at
  once and an unchanged file costs a 304 with no body. Before, the server sent no cache policy at all and browsers guessed.

## [1.3.2] - 2026-11-21

### Fixed

- Card headings ("About you", "Sign-in methods", "The sorter") and the sign-in heading no longer clot: the wonky display cut
  is kept for the page title, and smaller headings use the text optical size with normal spacing.
- The small section labels ("Shared by me", "Shared with me") are set in the text face with tracking, not in the serif.
- On short sign-in panels the text under the headline stays visible and clear of the sun: the headline block is capped at
  just over half the panel instead of the paragraph being hidden.

### Changed

- Icons use a 1.65px stroke instead of 2px, so they match the weight of the text beside them.

## [1.3.1] - 2026-11-21

### Changed

- The upload progress bar grows by scaling instead of changing its width, so it moves on the compositor and does not re-lay
  out the tray on every tick.
- The assistant's typing dots pulse in opacity and size instead of hopping up and down.
- A hovered picture zooms in 300 ms instead of 420 ms, so it answers the pointer sooner.

## [1.3.0] - 2026-11-21

### Changed

- The soft look was too uniform, with everything rounded and floating. Radii now come in three sizes (7px for controls, 10px
  for pictures and rows, 14px for panels and dialogs) and only counts, chips and avatars are round.
- The top navigation is part of the bar instead of a pill of buttons: plain links, the open page marked by an accent rule on
  the bar's own edge. Phones keep the bottom bar with the same rule on its top edge.
- Surfaces are separated by a hairline and tone instead of shadow, so dark pages stop reading as floating slabs. Shadows
  remain on menus and dialogs only. Pictures sit flat and zoom inside their frame on hover.
- The category index is a column of its own with one hairline, a bar on the open row, one fine guide line per level, and
  aligned tabular counts.
- Headings and the wordmark use Fraunces with its wonky letterforms and a sharper optical size, metadata is smaller and
  muted, and counts, sizes and percentages use tabular figures.
- The upload area is one quiet dashed line instead of a block, so the files stay the focus.

## [1.2.2] - 2026-11-21

### Fixed

- Pictures on the review page, and in any long list, no longer turn into broken images. The thumbnail cache dropped its
  oldest entry once it held 400 and revoked that picture's object URL even when the picture was still on screen; with
  hundreds of rows mounted, the top ones broke as soon as the cache filled. An entry is now only released when nothing
  shows it.
- Thumbnails load six at a time with one retry, instead of hundreds at once, and a failed load is asked for again the next
  time instead of staying blank.

## [1.2.1] - 2026-11-21

### Fixed

- The illustration on the sign-in page no longer runs out of bounds on smaller windows. It is chosen by the shape of its
  panel instead of the width of the window, so the portrait scene is used only where the panel is roughly phone-shaped and
  the wide scene, which always shows whole, everywhere else. Before, tablets and short windows cropped the rooms off the
  bottom edge and let the headline run under the sign-in form.

## [1.2.0] - 2026-11-21

### Changed

- A softer look across the whole app, in light and dark. The catalogue style (hairline rules, 4px corners, paper grain,
  halftone and sepia pictures, file numbers, mono capital labels) is replaced by a warm oat and clay palette by day and a
  deep charcoal by night, rounded corners, pill buttons, tabs and search, and soft shadows in place of hard lines.
- Pictures show in full colour, every file card is the same size, and the bulk-select tick sits in the picture's corner.
- The sign-in illustration takes its room and tunnel colours from the theme, so its labels stay readable by day.
- On phones the tab bar is a bottom sheet with a soft top edge and a pill under the open page.
- Page eyebrows read plainly ("Your drive", "Needs a look", "Your account") instead of in catalogue language.
- Pressed buttons give a little (scale 0.96), pictures get a faint black or white edge, headings balance their lines, and
  modals blur what is behind them and keep scrolling inside themselves.

## [1.1.1] - 2026-11-11

### Fixed

- The "Move to..." picker in the selection bar no longer shows as a huge boxed frame: its placeholder used the class name
  `empty`, which the empty-state blocks already style (large padding, border, background).
- The tick box on a card is a round white ring that becomes an accent circle with a check, placed on the picture instead of
  over the specimen number, and readable on both light and dark pictures.

## [1.1.0] - 2026-11-11

### Added

- Select certain or all pictures in a folder and move them together. Tick a card with the box in its corner (or ctrl-click;
  shift-click ticks a range), then drag any ticked picture onto a folder in the tree, or use "Move to..." and "Unsort" in
  the bar that appears. Only the ticked pictures move: dragging an unticked one moves just that one. `Escape` clears the
  selection, and "Select all" takes everything loaded in the view. The server side is `POST /api/files/move`.

### Changed

- One shared folder picker replaces the four separate drop-downs (filing a review item, a file's category, moving a folder,
  moving a selection). Its list is drawn by the app: indented by depth with a corner mark, never wider than the window,
  opened above the button near the bottom of the screen, and usable from the keyboard (arrows, Enter, Escape, typing the
  first letters of a name). This fixes folders running off the edge of the screen.

## [1.0.2] - 2026-11-11

### Fixed

- Typing "yes" or "no" in the assistant chat answers the card that waits for one, exactly like its buttons. Before, the
  model was asked what a bare "yes" meant and made something up.
- The assistant no longer repeats a claim that it moved, made or found something when it listed no action: such an
  answer is replaced by a plain "I have not changed anything yet" with an example of what to ask.
- The assistant knows how many files wait in the review queue, and is told never to guess a number or say that it did
  something itself.

## [1.0.1] - 2026-11-11

### Fixed

- The folder drop-downs (file a review item, move a folder, file from the drive) show the hierarchy again: subfolders carry a visible corner mark and an indent. The old indentation used invisible spaces that some browsers drop from a drop-down list.

## [1.0.0] - 2026-11-11

The first stable release. Since 0.11 the app gained an object-store tier (files stored encrypted in an EU bucket, with a
small disk cache), per-account quotas, trace ids, a self-hosted assistant that builds folders, teaches the sorter, finds
pictures by description and writes files, a background sorter and duplicate search, shared folders with subfolders,
folder-scoped search and a reworked review desk. Code scanning has no open alerts and the shipped dependencies audit
clean; the one remaining finding is a moderate `minimatch` issue in the lint tooling, which never runs on the server.

### Fixed

- When the assistant searches for pictures, its final sentence now states what the search really found and that nothing has moved yet. Before, it repeated the model's guess ("I found 66 pictures and moved them") written before the search ran.

## [0.17.0] - 2026-11-09

### Fixed

- Unpacking a zip no longer hangs silently when storing one of its files fails: that file is skipped and counted, the rest is unpacked, and a failure that would hit every later file (no room left, storage unreachable) stops the unpacking and reports it.
- A zip that failed half way is no longer deleted afterwards; it stays so the person does not have to upload many GB again. Only a zip that was read to the end is removed.

### Added

- Searching while a folder is open looks in that folder and every folder below it. The results page says so and has a link to search everywhere.

### Changed

- Dependabot no longer proposes numpy 2.5 for the vision service: it needs Python 3.12 and the image is on 3.11, so the monthly pull request could not install.

### Security

- The remaining code-scanning path findings are closed at the places that touch the disk (a path is proven to be inside the storage folder right there), the OpenDocument preview reads the XML with a parser instead of patterns, and `re2js` (lint tooling) is pinned to the patched release.

## [0.16.0] - 2026-11-09

### Added

- Tell the assistant to find certain pictures and put them in a folder ("put all the dog pictures into Dogs"). It matches your description against the pictures with the same CLIP model that sorts them, shows a card with how many matched (and a strip of thumbnails), and moves exactly those pictures only after you confirm. A folder that does not exist yet is made first; nothing is made when nothing matches. The vision service gained `POST /embed-text` for this. `FIND_MIN_SIMILARITY`, `FIND_WINDOW` and `FIND_MAX` tune how strict the match is.

## [0.15.9] - 2026-11-09

### Changed

- The object store for the files is now Contabo Object Storage in the EU instead of Backblaze B2 in the US: the privacy text and the setup guide say so, which also removes the transfer-to-a-third-country check.

## [0.15.8] - 2026-11-08

### Fixed

- A picture sent to the vision service is read into memory first (up to 64 MB), and a read that fails while a request is cut off no longer stops the server. The blob store touches a file's time whenever it is used, which made Node's lazy file reads fail and crashed Burrow in a loop as soon as the object store was switched on.

## [0.15.7] - 2026-11-08

### Changed

- Every button and control that shows only an icon (the folder tools, the viewer's close and arrows, the share and upload controls, the theme and account buttons, the send button and more) now tells you what it does when you hover it, not only to screen readers.

## [0.15.6] - 2026-11-08

### Fixed

- On the Review page a long file name (such as a bare id) no longer wraps over the sorter's percentage and the buttons: it is cut with an ellipsis, and the buttons move to their own line when they do not fit beside the name.

## [0.15.5] - 2026-11-08

### Added

- A shared folder now opens like the drive: its own files plus a card for every subfolder, each of which opens in turn, with a path to climb back up. Only folders inside the shared one can be reached through the link.

### Fixed

- The kind filter above the files counts only what the open folder holds, so it lists just the kinds that are in it.

### Security

- Every place that reads, writes or removes a staged upload, an unpacked zip entry or a cached blob now first proves the path lies inside the storage folder, which closes the code-scanning path-injection findings at their source instead of dismissing them.

## [0.15.4] - 2026-11-08

### Security

- The account export is written with `yazl` instead of `archiver`, which removes the vulnerable `glob`/`minimatch` chain from the shipped dependencies; `npm audit --omit=dev` is clean. The export also opens one file at a time now.
- Updated `re2js` (a lint-only dependency) to the patched release.

## [0.15.3] - 2026-11-08

### Fixed

- A pasted folder tree no longer turns the sentences around it ("Good, create these:", "Which categories would you also recommend?") into folders. A question next to the tree is answered by the assistant, which now also sees what the sorter recognised in the unfiled pictures, so its recommendations are based on your images.
- A lint error and a slow regex in the folder outline reader that failed CI on 0.15.2.

## [0.15.2] - 2026-11-08

### Fixed

- The assistant no longer writes the tree path ("Nature > Alps") into folder names; it creates the folder inside its parent instead. Existing folders named that way are renamed to their plain name.
- A folder outline pasted into the assistant (`|- Furry`, indented lists, notes such as "make categories for: A, B") is built exactly as drawn, with every folder under the right parent, without asking the model to retype it.

### Added

- The assistant can rename a folder.

## [0.15.1] - 2026-11-08

### Fixed

- The assistant page no longer scrolls as a whole on wide screens; only the conversation scrolls and the message box stays in view.

## [0.15.0] - 2026-11-08

### Added

- Files can be encrypted on the server before they go to the bucket (`BLOB_ENCRYPTION_KEY`, AES-256-GCM, a new IV per
  file), so the storage provider only holds bytes it cannot read. A changed object or a wrong key fails the read instead
  of being served; objects stored before encryption was switched on are still readable. See the deploy README.

## [0.14.0] - 2026-11-08

### Added

- An S3-compatible bucket (Backblaze B2) can now be the store of record for the files, with the VPS disk as a cache in front of
  it (`S3_*`, `BLOB_CACHE_GB`). Files are written to the bucket before an upload counts as stored, in parts for big ones (the
  old single request stopped at 5 GB); a file that is not on the disk streams from the bucket to the reader at once and is
  cached on the way, once however many people ask for it; the least recently used files are removed from the disk when the
  cache is full or the disk is short, never the only copy; files stored before the bucket was added are copied into it in the
  background. See the deploy README for the Backblaze setup.

## [0.13.0] - 2026-11-08

### Added

- A storage limit per account (`USER_QUOTA_GB`, 25 by default, 0 for none; one account can have its own in
  `users.quota_bytes`, 0 meaning no limit). It is checked before anything is accepted: a single upload, the start of a
  big upload (so it fails at once, not after hours), a link import (which stops at what is left), a zip (which stops
  unpacking at what fits) and files the assistant writes. The profile page shows how much is used. Every write is also
  refused while the disk has less than `DISK_RESERVE_GB` (10 in production) free, so a full disk can never take the
  other applications on the server down.

## [0.12.0] - 2026-11-08

### Changed

- Deleting a category now deletes the categories inside it too, in one step. The files in them are never deleted: they
  move up to the parent of the deleted folder (or to Unsorted for a top-level one). The dialog says how many folders and
  files are affected before you confirm. The assistant's "remove folder" follows the same rule.

### Added

- Trace ids. Every request gets one (the browser makes it, the server keeps it), it is written on every log line of the
  request, returned in a header and in every error, and passed on to the vision and model services. When something
  fails on our side or the connection drops, the message says so plainly and shows `Reference: <id>` with a button to
  copy it; `organizational/deploy/vps/trace.sh <id>` then shows what happened. Refusals ("that name is taken") keep
  their own words.
- Select several categories (the new Select button above the tree; click, or shift-click for a range) and delete them
  together. A folder ticked together with its own subfolder is counted once.
- The assistant can also unsort a folder or everything, remove a folder or all folders, and write files into the
  drive: Markdown, plain text, CSV, SVG drawings, and PlantUML, Mermaid or Graphviz diagrams. Anything that changes
  or removes what is there waits as a card with "Do it" and "Keep as it is" until you answer; nothing is deleted (a
  removed folder lifts its files and subfolders up one level). It now also knows how many files each folder holds.
  SVG drawings with scripts, outside references or event handlers are refused, and every file is served in a sandbox.
- "Sort now" can be left alone: close the browser, come back later, and the same bar is there with how many files are
  done of how many, and the time left. The bar sits at the top of every page while the sorter works, not only on Review.
- "Same picture, other size" is searched in the background, a batch of 1,000 files a minute (`DUPLICATE_BATCH`) and
  right after a sort run, and the findings are stored. The Duplicates page only reads them, shows how many pictures are
  compared so far and fills in by itself; nothing has to be started, and a big drive no longer makes the page wait.
  A vector index makes the comparison about 30 times faster (11,100 pictures in 20 s, all 100 planted copies found),
  so a drive is worked through within minutes of the update.
- A run survives a server restart or a deploy. It is written down when it starts and taken up again by the next start,
  with the same total and what was left of it.

### Fixed

- A message you typed showed twice in the chat while the answer was being written.
- The sorter's three workers all started by asking for the same file, so a picture could be classified up to three
  times and counted each time, which pushed the progress past 100%. They now take turns claiming the next file.

## [0.11.0] - 2026-11-08

### Added

- Assistant chat: a page where you tell a language model how your pictures should be organised. It creates folders
  (also inside other folders) and teaches the sorter your own words for what a folder holds: each phrase is scored next
  to the folder name from then on. The answer streams in as it is written, with the actions shown as cards. The model
  (llama.cpp, Qwen2.5 3B) runs in a container on the same server with no route to the internet or the database, so
  nothing is sent to a third party. The chat and what it taught go into the account export and are deleted with the
  account. Needs `LLM_SERVICE_URL`; see the deploy README.
- Review: select several files at once. Click selects, shift-click takes the whole range from the last click, ctrl-click
  adds one, "Select all guessed as..." takes every file with the same best guess. A bar then accepts the guesses, files
  the selection into one category or leaves it unsorted.

### Removed

- The one-off start-up pass that rewrote file names with percent escapes (it ran with 0.10.0).

## [0.10.0] - 2026-11-07

### Added

- Import from a link: paste a direct download link and the server fetches the file itself (a zip is unpacked), so your
  own upload speed does not matter. Only public http and https addresses on ports 80 and 443 are allowed; the address
  is checked after DNS and again on every redirect, and the connection is pinned to the checked address. Capped by
  size (10 GB) and by two parallel imports per account.
- The uploads panel shows the speed and a live countdown of the time left (per file and in total), also for zips being
  unpacked and for link imports.
- Uploads resume: asking again for the same file returns the unfinished session and the pieces it already has, so only
  the rest is sent. Before, every retry started from zero.
- An optional HTTP/1.1-only upload address (`UPLOAD_ORIGIN`): measured 22 against 12 Mbit/s on a home line, because a
  browser carries every HTTP/2 or HTTP/3 request on one connection. The page probes it and falls back to its own
  origin if it cannot be reached.

### Changed

- The uploads panel is no longer a live region for screen readers, because the time left changes every second.
- The frontend has a `test` script, run in CI.

## [0.9.0] - 2026-11-06

### Added

- Share your whole drive: one link to everything you have, from the Drive page ("Share my drive") or the Shared page, with the same options as any link (anyone with it or specific people, permanent or expiring, revocable). The public page and the viewer work as before, and a big drive or category is read 200 files at a time with a Load more button, where a link used to stop at 500 files.
- Registration is open to everyone and every account is equal: there is no owner, no admin and no setup step.
  `REGISTRATION_OPEN` is gone from the configuration.
- Account deletion is no longer refused for the first account, since nothing treats it as special any more.

### Changed

- New look, "The Archive": serif display type with a paper and olive palette and a vermilion accent, a masthead with
  tabs, search (`/` or Cmd/Ctrl+K), Upload and the account menu, a bottom tab bar on phones, and new sign-in art.

### Fixed

- The Shared page's link rows no longer run off the right edge of a phone screen; their buttons wrap.
- The legal pages no longer grow wider than a phone screen (long words wrap, the header wraps).
- The small uppercase labels, phone tab labels and footer text were about 10px and are now 11px.

## [0.8.0] - 2026-11-04

### Added

- Profile, "Your data": a switch for the NSFW check (off for new accounts; withdrawing it deletes the stored scores), a
  zip export of everything an account holds, and self-service account deletion that also removes blobs no other
  account uses. The only admin account cannot delete itself.
- `GET /api/me/export` and `DELETE /api/me`; `nsfwOptIn` on `PATCH /api/me`.

### Changed

- The NSFW model no longer runs for accounts that did not opt in, and a picture without a score is never auto-filed into
  a category with a public preview link.
- Privacy policy and terms describe the above instead of listing it as missing.
- Updated `katex` to 0.18.2 (Dependabot alert).

## [0.7.4] - 2026-11-02

### Changed

- Privacy policy and terms of use rewritten for open registration: the operator is the controller, DSGVO applies in
  full, and the missing self-service export, account deletion and per-account NSFW opt-out are stated plainly.
- README and deploy notes no longer say registration stays closed after the first account.

## [0.7.3] - 2026-11-01

### Added

- `robots.txt` and `sitemap.xml` so search engines can find the sign-in page and the legal pages; share links and
  every signed-in route are disallowed.
- Meta description, canonical link and Open Graph tags on the page shell.

## [0.7.2] - 2026-10-27

### Added

- Files that no folder fits by type (mp3, mp4, py, html, zip, no extension) are listed on the Unsorted page with one button, "Create the folders and sort", that makes an Audio, Video, Code, Archives and so on folder for exactly the kinds that have none and files them.
- Files without an extension or with a generic type are recognised from their first bytes (mp4, mp3, zip, pdf, ogg, flac, wav, webm, 7z, rar, gzip), when uploaded and when sorted.
- Test coverage is measured (API through Node's built-in coverage, vision through pytest-cov) and uploaded to Codecov from CI.
- A README in the shape of the other projects: demo clip, a screenshot per feature, test and CI tables.

### Fixed

- Pictures of scenery with a person in them (a summit photo) stayed in Unsorted; `Nature` and `Documents` folders are now also scored under mountain-scenery and scanned-page phrasings.
- In the slide viewer the arrow keys moved to the next file instead of the next slide.

## [0.7.1] - 2026-10-27

### Changed

- Every scrollbar is the same thin, arrowless bar in the theme's colours, and the folder tree no longer scrolls sideways.

## [0.6.1] - 2026-10-27

### Fixed

- Drawn pictures stayed in Unsorted: the folder names were still scored on their own, so a competitor label such as "a screenshot" beat `Furry` on artwork. Every folder is now scored under its several phrasings, summed, as the 0.5.0 notes said it was.

## [0.6.0] - 2026-10-27

### Added

- Every file in the drive has a page icon in its kind's colour with its extension on it (DOCX blue, XLSX green, PPTX orange, PDF red, code violet, routes teal, and so on).
- The sorter files by type: a folder named after an extension (DOCX, GPX, "png files") or after a kind (Documents, Code, Routes, Archives, Spreadsheets, Presentations, Audio, Video) takes matching files, the extension folder first.

### Fixed

- "Sort all now" said nothing was waiting for files the sorter had already looked at and left in Unsorted; it now looks at everything in Unsorted again, so new folders take effect.

## [0.5.0] - 2026-10-26

### Added

- "Sort all now" runs in the background without a time limit (it used to stop after four minutes, about 200 files); the button shows `done / total`, the Review page a progress bar, and it can be left and come back to. `SORT_CONCURRENCY` sets how many files are classified at once.
- The ratings are fixed automatically after every sorting run and once at start-up: pictures the NSFW model scores as explicit leave SFW, and the reverse.
- Folders are scored under several phrasings (the name, "<name> artwork", "an illustration of <name>", plus aliases such as an anthropomorphic animal character for Furry), summed, so drawn pictures land in the right folder more often.
- The drive loads 200 files at a time with a Load more button instead of stopping at 200.
- The viewer opens routes (GPX, TCX, KML, GeoJSON) with a drawn map, distance, climb, time and elevation profile; source files with syntax highlighting; Markdown rendered; JSON pretty-printed. The drive has Code and Routes filters.
- Big uploads: files of 48 MB and more go up in 16 MB pieces, eight at a time, each retried on its own and written straight into place on the server, so a 5 GB file is sent as fast as the line allows (measured locally: 5 GB in 14 seconds) and finishes in seconds. Files up to 20 GB and zips unpacking to 32 GB are accepted (`MAX_FILE_GB`, `ZIP_MAX_TOTAL_MB`).

- The left sidebar is resizable: drag its edge (or use the arrow keys when it is focused, double-click to reset); the width is remembered.

### Fixed

- Zip contents were not filed into the folder the zip was uploaded from.
- The previewer's type list was missing the old Office formats, which broke the type check in CI.

### Changed

- Release workflow redesigned: the web image (api and frontend) is built only when its files changed, the AI detector image only when asked for (`[vision]` in the release notes, or ticked on a manual run); unchanged components reuse their image. Deploy takes a tag per component, shows the release version even for a reused image, and a registry tidy job removes old and duplicate image versions.
- CI runs the web, vision and smoke jobs only when their files changed.

## [0.3.0] - 2026-10-26

### Added

- Duplicates page: byte-identical files and near-identical pictures (same picture saved at another size or quality, found from the sorter's picture embeddings), keep the best copy, remove the rest one group at a time or all at once.
- Rating check on the Review page: moves pictures that the NSFW classifier puts on the other side of an SFW / NSFW folder pair.
- "Re-sort" on a folder sends its files back to the sorter.
- Filter the drive by kind of file (pictures, documents, spreadsheets, presentations, archives, audio, video, other) with counts.
- Unzip zips that are already in the drive, one or all: the contents are saved in the zip's folder and the zip is removed; zips inside zips are unpacked too, on upload as well.
- Previews for old Office files too (.doc, .xls, .ppt), read in the browser.
- Zip contents are filed into the folder the upload was started from.
- Previews for everything: text and code, CSV, PDF, Word (docx), Excel (xlsx), PowerPoint (pptx) and OpenDocument files, audio, video and zip contents open full screen from Details and on share pages; anything else shows a clear "no preview" card with Download.
- Choose the avatar from the pictures already in the drive, besides uploading one.
- "Unsort everything" on the Review page: every file back to Unsorted and queued for the sorter, folders stay; asks first.
- Full-screen viewer: click the picture in Details to see the original, click again for the real pixel size, arrow keys step through the folder.
- Where a picture was taken: the photo's own GPS position and time are read at upload, the sorter guesses a landmark or kind of scene (about a hundred well-known places and scenes), Details shows both with a map link, search finds the place, and a folder named after the place (for example "Paris") takes the picture.
- Zip uploads run in the background with a progress bar (uploading, then unpacking entry by entry), and the server pushes results over a live event stream: unpacking finished or failed, and how many files the sorter decided, shown as a notification on any page.

### Changed

- The interface text is a step smaller.
- Folders named SFW / NSFW (and safe, explicit, adult ...) are decided by the NSFW classifier instead of the zero-shot labels, which cannot read those words from a picture; the grey zone goes to review.
- Pictures that fit none of your folders stay in Unsorted instead of being forced into the closest one: competing labels for everyday objects, people, screenshots, documents, food and rooms, and a review floor under which no guess is offered.

## [0.2.0] - 2026-10-26

### Added

- Share links to a file or a whole category: open to anyone with the link, or only to the accounts you add; permanent or expiring (1 hour to 30 days), revocable, editable. A "Shared" page lists links you made and what was shared with you, and `/s/<token>` is the public viewing page.
- Upload a `.zip`: its files are unpacked and stored one by one (folders, hidden files and macOS resource forks are skipped, entry count and unpacked size are bounded).
- Bulk upload runs three files at a time and waits out a rate limit instead of failing.
- "Sort all now" on the Unsorted view.

### Fixed

- Sorting never worked in production: the API did not send the vision service's token, so every classification was refused with 401.
- "Sort now" processes the whole backlog instead of one batch of 100, and reports what is still waiting.
- "Too many uploads": the upload limit is 3000 per 15 minutes and the general API limit 3000; thumbnails and downloads no longer count against it.

### Changed

- The whole interface is redesigned: neutral surfaces, hairline borders instead of shadows, small radii, Geist type and one terracotta accent, in light and dark.

## [0.1.7] - 2026-10-26

### Changed

- The owner setup token is gone: the first account is created by password or by signing in with GitHub, Microsoft or Google.
- Sign-in form and provider buttons restyled: flat, bordered, no glows.

## [0.1.6] - 2026-10-26

### Changed

- Bottom bar now matches the other apps: copyright, build chip, Status, Impressum, Privacy Policy and Contact.
- Google sign-in is configured on the live site.

## [0.1.5] - 2026-10-25

### Changed

- Sign-in page always fits the screen, at any size.
- The colour panel is removed everywhere; a light and dark mode toggle replaces it (sidebar and sign-in page), following the system setting until chosen.
- GitHub, Microsoft and Google icons are always shown; a provider that is not set up yet is dimmed.
- Bottom bar on every page with copyright, the legal pages and the running version.

## [0.1.3] - 2026-10-25

### Changed

- Sign-in illustration redrawn: carved tunnels and rooms, works in light and dark.
- Secondary text keeps at least AA contrast on the light palette; first-visit contrast is medium.
- Clickable prototype in `prototypes/` that reuses the real screens with example data.

## [0.1.2] - 2026-10-25

### Changed

- Sign-in page redesigned: burrow cross-section illustration, GitHub, Microsoft and Google as icon buttons with tooltips instead of text.
- Neutral example room names in the illustration.

## [0.1.1] - 2026-10-25

- The first account now needs a setup token (`OWNER_SETUP_TOKEN`), and a provider login cannot create it: a new
  public hostname must not let a stranger become the owner. The sign-up page shows the field when it is needed.

## [0.1.0] - 2026-10-25

- Built `apps/api`: credential and OIDC login, revocable sessions, the ltree category tree with atomic subtree
  moves, content-addressed uploads with dedup, ranked name search, the review queue and the scheduler.
- Built `apps/vision`: OpenCLIP ViT-B/32 embeddings and zero-shot scoring plus a dedicated NSFW classifier on
  ONNX Runtime; measured latency and memory are recorded in ADR-0004.
- Built `apps/frontend`: drive, search, review, profile and the colour panel.
- Uploads live on the VPS disk with an encrypted nightly backup to Azure Blob Storage (ADR-0006), instead of Backblaze.
- Completed the Impressum, privacy policy and terms and serve them in the app at `/impressum`, `/privacy` and `/terms`.
- Added the production compose file, the forced-command deploy script, the Caddy vhost, the nightly backup
  timer and the restore drill, the release workflow, and an end-to-end smoke test.

- Scaffolded the repository: npm workspaces, tooling config, directory
  layout for `apps/api`, `apps/vision`, `apps/frontend`, `prototype`,
  `packages/shared`, and `organizational/`. No application code yet.
