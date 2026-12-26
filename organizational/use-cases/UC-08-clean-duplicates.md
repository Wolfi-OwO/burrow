# UC-08 Clean up duplicates

|               |                               |
| ------------- | ----------------------------- |
| Primary actor | Owner                         |
| Goal          | Remove near-identical copies. |
| Trigger       | The owner opens Duplicates.   |

## Preconditions

- The drive has files.

## Main success scenario

1. Burrow lists groups of likely duplicates.
2. The owner chooses what to keep.
3. Burrow removes the others.

## Extensions

- 1a. No duplicates: an empty state says so.

## Postconditions

- Only the kept copies remain.

## Business rules

- Nothing is removed without the owner's choice.

## Traceability

- API and screens: `GET /duplicates`, `POST /duplicates/clean`
- Tests: `application/tests/duplicates/`
