# UC-07 Share files

|               |                                    |
| ------------- | ---------------------------------- |
| Primary actor | Owner                              |
| Goal          | Give someone else access.          |
| Trigger       | The owner shares a file or folder. |

## Preconditions

- The owner is signed in.

## Main success scenario

1. The owner creates a link or picks a user.
2. Burrow records the share.
3. The recipient opens it.

## Extensions

- 1a. The owner revokes a share; access ends.
- 3a. The token is unknown or revoked: nothing is shown.

## Postconditions

- The recipient can read what was shared.

## Business rules

- A link exposes only the shared files.

## Traceability

- API and screens: `POST /shares`, `DELETE /shares/:id`, `GET /s/:token`
- Tests: `application/tests/shares/, application/tests/public/`
