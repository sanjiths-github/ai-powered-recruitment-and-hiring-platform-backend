# Socket.IO contracts

Connect to `http://localhost:5000` with `auth: { token: accessToken }`. Use the Socket.IO client, not a raw WebSocket client. The server accepts the configured frontend origin and does not authenticate sockets from cookies.

Tokens are checked on connection and every inbound event. Outgoing private events also recheck the receiving socket's token and database session; logout, expiry and suspension disconnect that socket. Authorization is recalculated from the current application/company relationship for message operations. UUID knowledge does not grant access.

Every client event can supply an acknowledgement callback receiving `{ success: true, data }` or `{ success: false, error: { code, message } }`. More than 120 inbound events/minute disconnects the socket. Persisted messages additionally have a 30/minute sender limit and a 5,000-character maximum.

| Client event               | Payload                             | Behavior                                                                                                                       |
| -------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| conversation:join          | conversationId                      | Validates application participation; joins a server-named room                                                                 |
| conversation:leave         | conversationId                      | Leaves that room                                                                                                               |
| message:send               | conversationId, clientId UUID, text | Persists atomically before acknowledgement; same sender/clientId retry returns the same message; conflicting reuse is rejected |
| message:delivered          | messageId                           | Recipient explicitly acknowledges delivery                                                                                     |
| message:read               | messageId                           | Recipient explicitly acknowledges read and delivery                                                                            |
| typing:start / typing:stop | conversationId                      | Validates writable participation and emits to current participants                                                             |
| presence:update            | conversationId, online boolean      | Shares explicitly client-reported presence with authorized participants                                                        |

| Server event                               | Meaning                                                                                                     |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| message:new                                | Persisted message; includes id, clientId, senderId, conversationId, text, UTC createdAt and durable eventId |
| message:ack                                | Immediate persisted-message acknowledgement to sending socket                                               |
| message:delivered / message:read           | A recipient explicitly acknowledged the referenced message                                                  |
| typing:started / typing:stopped            | Ephemeral authorized typing indication                                                                      |
| presence:changed                           | Client-reported presence; not a guaranteed inferred online/offline state                                    |
| notification:new                           | Durable inbox record with type, data and eventId                                                            |
| application:submitted                      | Application transaction committed                                                                           |
| application:status-updated                 | Human status change committed                                                                               |
| invitation:received / invitation:responded | Candidate invitation or response persisted                                                                  |
| interview:scheduled / interview:responded  | Interview proposal or candidate response persisted                                                          |
| company:verification-updated               | Administrator company decision persisted                                                                    |
| job:updated                                | First publication notification for company followers                                                        |
| saved-search:matched                       | Hourly aggregated matching-job notification                                                                 |
| ai:task-updated                            | Completed AI task available for owner review                                                                |
| message:received                           | New-message notification payload, separate from full message:new content                                    |

`conversation:updated` and `match:completed` from the original wish list are not emitted. There is no automatic presence-disconnect inference or server-side multi-device presence aggregation.

## Persistence and reconnect recovery

The application transaction creates one conversation. Active company members may read it; viewers cannot write. Private user notification rooms are server-owned. Full message delivery enumerates currently authorized recipients rather than trusting a previously joined conversation room, so revoked membership cannot keep receiving private messages through stale room membership.

Outbox rows commit with the business change. The API dispatches them at least once; clients deduplicate using `eventId`, and messages using their persisted message ID/client ID. Outbox dispatch is not proof of client delivery. Only explicit `message:delivered` and `message:read` acknowledgements create receipts.

After reconnect, fetch `GET /api/v1/conversations`, then `/conversations/:id/messages?limit=30`. History is newest first. Use `nextCursor` to page backwards; the cursor must belong to the same authorized conversation. Fetch `/notifications` to recover missed business events. PostgreSQL records survive API restarts; sockets and typing do not.

The current implementation supports one API process. Multiple instances need a shared Socket.IO adapter and coordinated outbox dispatcher. PostgreSQL AI task claims already coordinate worker processes independently of this socket limitation.
