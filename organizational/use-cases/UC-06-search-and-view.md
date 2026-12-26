# UC-06 Search and view

|               |                             |
| ------------- | --------------------------- |
| Primary actor | Owner                       |
| Goal          | Find a file and look at it. |
| Trigger       | The owner types a search.   |

## Preconditions

- The owner is signed in.

## Main success scenario

1. The owner enters a term.
2. Burrow lists ranked results and where each one lives.
3. The owner opens a file and sees a preview.

## Extensions

- 2a. Nothing matches: an empty state says so.
- 3a. The type cannot be previewed: a card offers the download.

## Postconditions

- The file is found and shown.

## Business rules

- An owner only ever sees their own files and files shared with them.

## Traceability

- API and screens: `GET /search`, `GET /files/:id/content`
- Tests: `application/tests/files/`
