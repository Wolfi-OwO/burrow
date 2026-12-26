# UC-03 Organise folders

|               |                                                           |
| ------------- | --------------------------------------------------------- |
| Primary actor | Owner                                                     |
| Goal          | Keep a tree of folders that matches how the owner thinks. |
| Trigger       | The owner creates, renames, moves or deletes a folder.    |

## Preconditions

- The owner is signed in.

## Main success scenario

1. The owner changes the tree.
2. Burrow moves the folder and everything below it.
3. The tree shows the new structure.

## Extensions

- 1a. Deleting a folder that has content asks what happens to the content.

## Postconditions

- The tree reflects the change.

## Business rules

- Files follow their folder when it moves.

## Traceability

- API and screens: `GET /`, `POST /`, `PATCH /:id`, `POST /:id/move`
- Tests: `application/tests/categories/`
