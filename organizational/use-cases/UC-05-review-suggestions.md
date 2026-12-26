# UC-05 Review suggestions

|               |                             |
| ------------- | --------------------------- |
| Primary actor | Owner                       |
| Goal          | Decide the uncertain cases. |
| Trigger       | The owner opens Review.     |

## Preconditions

- The review queue has items.

## Main success scenario

1. Burrow shows each file with the suggested folder.
2. The owner accepts it or picks another folder.
3. Burrow files it and learns from the correction.

## Extensions

- 2a. The owner leaves it unsorted.

## Postconditions

- The decided items leave the queue.

## Business rules

- A resolved item does not come back.

## Traceability

- API and screens: `/review`, `POST /:id/teach`
- Tests: `application/tests/sorting/`
