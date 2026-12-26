# UC-10 Administer users

|               |                                        |
| ------------- | -------------------------------------- |
| Primary actor | Administrator                          |
| Goal          | Keep the instance in order.            |
| Trigger       | The administrator opens the user list. |

## Preconditions

- The account is an administrator.

## Main success scenario

1. The administrator sees accounts and their storage use.
2. The administrator removes an account if needed.

## Extensions

- 1a. An ordinary account is refused.

## Postconditions

- The user list is current.

## Business rules

- Administrators have no storage limit.

## Traceability

- API and screens: `GET /admin/users`, `DELETE /admin/users/:id`
- Tests: `application/tests/admin/`
