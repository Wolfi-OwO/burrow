# UC-04 Sort files automatically

|               |                                                 |
| ------------- | ----------------------------------------------- |
| Primary actor | Owner                                           |
| Goal          | Have new files filed without doing it by hand.  |
| Trigger       | The scheduled run, or the owner starts sorting. |

## Preconditions

- There are unsorted files.

## Main success scenario

1. Burrow scores each unsorted file against the owner's folders.
2. A confident match is filed.
3. An uncertain match goes to review.

## Extensions

- 1a. The classifier is unavailable: files stay unsorted.
- 2a. A folder rule applies: the rule decides.

## Postconditions

- Files are filed or waiting for review.

## Business rules

- A file is not processed twice in one run.
- Sensitive content is never filed without the check that gates it.

## Traceability

- API and screens: `POST /sorting/run`, `GET /sorting/status`
- Tests: `application/tests/sorting/, application/tests/cluster/`
