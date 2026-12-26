# UC-02 Upload files

|               |                                 |
| ------------- | ------------------------------- |
| Primary actor | Owner                           |
| Goal          | Get files into the drive.       |
| Trigger       | The owner drops or picks files. |

## Preconditions

- The owner is signed in.

## Main success scenario

1. The owner selects files.
2. Burrow uploads them in chunks and shows progress.
3. Burrow stores each file encrypted and records its details.
4. The files appear in the drive.

## Extensions

- 2a. The connection drops: the upload resumes from the chunks already received.
- 3a. The content already exists: it is not stored twice.
- 3b. The quota or size limit would be exceeded: the upload is refused.

## Postconditions

- The files are stored and listed.

## Business rules

- Identical content is stored once.
- Ordinary accounts have a storage quota.

## Traceability

- API and screens: `POST /uploads`, `PUT /uploads/:id/chunks/:index`, `POST /uploads/:id/complete`
- Tests: `application/tests/files/, application/tests/quota/`
