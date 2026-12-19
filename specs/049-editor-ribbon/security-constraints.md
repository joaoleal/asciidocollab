# Security Constraints: Editor Toolbar as a Ribbon

1. `toolbarRows` is validated at both layers: the `PUT /auth/me/editor-preferences` body schema declares
   `{ "type": "integer", "enum": [...TOOLBAR_ROWS_VALUES] }` with `additionalProperties: false` kept, and the
   domain accepts it only through `ToolbarRows.parse`, which fails with `ValidationError` outside the set (the save use
   case returns that failure, which the route maps to 400); the entity takes only a `ToolbarRows`. A route test covers `3`, `0`, `1.5`
   and `"two"` → 400 with nothing stored, and `"2"` → accepted and stored as the number `2` (Fastify's default AJV
   type coercion, unchanged for this route).
2. The route reads and writes only the authenticated caller's record (user ID from the session, never from the body or
   URL). No user or project identifier is added to the request.
3. The route's contract records the deliberate "no rate limit" decision and its reason (authenticated, single own-row
   upsert, no fan-out).
4. The web hook accepts `toolbarRows` only as `1` or `2` from local storage and from the account GET; any other value
   falls back to `2`.
5. Tooltip text, markup hints, More-menu entries and unavailable-action reasons render as React text nodes; no
   `dangerouslySetInnerHTML` in the ribbon or the new `Toolbar` primitive.
6. Ribbon commands change the document only through CodeMirror transactions on the existing editor path; the ribbon adds
   no paste, import or render path and does not touch the preview sanitizer.
7. Hiding the Write, Insert and Table tabs from read-only users is presentation only; edit authorization stays where it
   is enforced today and is not moved into the ribbon.
