# UC-01 Sign in

|               |                         |
| ------------- | ----------------------- |
| Primary actor | Owner                   |
| Goal          | Reach the own drive.    |
| Trigger       | The owner opens Burrow. |

## Preconditions

- An account exists.

## Main success scenario

1. The owner enters username and password, or picks a passkey or a sign-in provider.
2. Burrow checks the credential and opens a session.
3. The drive is shown.

## Extensions

- 1a. No account yet: the owner registers first.
- 2a. Wrong credential: refused without saying which part was wrong.
- 2b. Too many failed attempts: further attempts are rate limited.

## Postconditions

- A session is open.

## Business rules

- Passwords are never written to logs.

## Traceability

- API and screens: `POST /login`, `POST /register`, `POST /passkey/options`, `GET /:provider`
- Tests: `application/tests/auth/`
