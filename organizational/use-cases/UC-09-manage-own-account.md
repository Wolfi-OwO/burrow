# UC-09 Manage the account

|               |                                            |
| ------------- | ------------------------------------------ |
| Primary actor | Owner                                      |
| Goal          | Control sign-in methods and personal data. |
| Trigger       | The owner opens the profile.               |

## Preconditions

- The owner is signed in.

## Main success scenario

1. The owner changes the profile, avatar, password, passkeys or linked providers.
2. The owner downloads an export of the account.
3. The owner can delete the account.

## Extensions

- 3a. Deletion needs the username and password.

## Postconditions

- The change is applied; a deleted account and its data are gone.

## Business rules

- Export and deletion cover only the owner's own data.

## Traceability

- API and screens: `/me`, `GET /me/export`, `DELETE /me`
- Tests: `application/tests/account/`
