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
| `toolbarRows: 3`, `0`, `"2"` or `1.5` | 400, as for any schema violation; nothing is stored |
| unauthenticated | 401, unchanged |

Authorization is unchanged: the route only ever reads and writes the authenticated user's own record.
