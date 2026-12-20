# Contract: editor preferences, `toolbarRows`

Existing routes, one new optional field. No new route.

## `GET /auth/me/editor-preferences`

Response 200 gains `toolbarRows: 1 | 2`. A user with no stored record, or a record created before this field, gets `2`.

## `PUT /auth/me/editor-preferences`

Body gains an optional `toolbarRows`, declared in the Fastify body schema as `{ "type": "integer", "enum": [1, 2] }`.
The schema keeps `additionalProperties: false` and `required: ["fontSize", "theme"]`.

| Request | Response |
|---|---|
| `toolbarRows: 1` with valid required fields | 204; the next GET returns `toolbarRows: 1` |
| `toolbarRows` omitted | 204; the stored value is kept (default 2) |
| `toolbarRows: 3`, `0`, `1.5` or `"two"` | 400, as for any schema violation; nothing is stored |
| `toolbarRows: "2"` | 204; Fastify's default AJV `coerceTypes` turns the numeric string into the integer `2`, as for every other field on this route, so the number `2` is stored |
| unauthenticated | 401, unchanged |

Rate limiting: none, deliberately, as the security constitution allows for cheap authenticated routes when the reason
is recorded. The route is authenticated, upserts one row (the caller's own record) with no fan-out, and the web client
debounces saves. The same one-line reason goes beside the route registration.

Authorization is unchanged: the route only ever reads and writes the authenticated user's own record.
