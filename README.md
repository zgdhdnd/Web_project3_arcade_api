# arcade-api

The backend for Battleship in [The Arcade](../the-arcade). It is a [Hono](https://hono.dev/) app running on Node, with MongoDB for storage and bcrypt for passwords.

The SvelteKit app is the only client. Browsers never call this API directly: SvelteKit's server calls it and passes the user's session token along.

The server owns every rule that matters: where the ships are, whose turn it is, whether a shot hits, and when the game ends. The rules themselves come from [`@jakechen/arcade-core`](https://www.npmjs.com/package/@jakechen/arcade-core).

## Run it locally

Requires Node 22.18 or newer.

```bash
npm install
npm run dev      # http://localhost:3000
```

Without a `MONGODB_URI`, `npm run dev` starts a local MongoDB on your machine and keeps its data in `.data/`. To use a real cluster instead, copy `.env.example` to `.env` and fill it in.

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs `src/` directly with type stripping and restarts on changes |
| `npm test` | Runs the API test suite against a throwaway in-memory MongoDB |
| `npm run build` | Compiles TypeScript to `dist/` |
| `npm start` | Runs the compiled server (what Render runs) |

## Environment variables

| Name | Required | Meaning |
| --- | --- | --- |
| `MONGODB_URI` | Yes (production) | MongoDB connection string, for example from MongoDB Atlas |
| `MONGODB_DB` | No | Database name inside the cluster. Defaults to `arcade` |
| `PORT` | No | Port to listen on. Render sets it. Defaults to `3000` |

Secrets live only in environment variables. `.env` is in `.gitignore`.

## Authentication

- **Sign up** stores the email (lowercased and unique at the database level) and a bcrypt hash of the password. The plain password is never stored or logged.
- **Log in** checks the hash, then creates a session. The response includes a random 256-bit session token. The database only stores a SHA-256 hash of it, so a leaked database can't be used to log in.
- **Requests** send the token in an `Authorization: Bearer <token>` header. SvelteKit keeps it in an `httpOnly` cookie and adds the header on the server.
- **Log out** deletes the session, so the old token stops working immediately. Sessions also expire after 7 days, through a MongoDB TTL index.
- **User data:** no response ever contains a password hash. Game responses only show other players' ids and usernames, never their emails.

## Endpoints

All requests and responses are JSON. Every error has the shape `{ "error": "message" }`. A 400 also includes `issues`, a list of `{ field, message }`.

### `GET /`

Health check. **200** `{ "name": "arcade-api", "ok": true }`

### `POST /api/auth/signup`

Creates an account and logs it in.

```json
{ "email": "ada@example.com", "username": "Ada", "password": "at least 8 chars" }
```

| Status | When |
| --- | --- |
| 201 | Created: `{ user: { id, email, username }, token }` |
| 400 | Invalid email, a username outside 2 to 20 characters, or a password shorter than 8 |
| 409 | An account with that email already exists |

### `POST /api/auth/login`

```json
{ "email": "ada@example.com", "password": "..." }
```

| Status | When |
| --- | --- |
| 200 | `{ user, token }` |
| 400 | Missing or malformed fields |
| 401 | Email or password is wrong |

### `POST /api/auth/logout`

Ends the current session. Needs the bearer token.

| Status | When |
| --- | --- |
| 200 | `{ ok: true }` |
| 401 | No valid session |

### `GET /api/auth/me`

| Status | When |
| --- | --- |
| 200 | `{ user }` |
| 401 | Not logged in |

### `GET /api/games`

Lists games. Works logged in or out.

**200**

```json
{
  "waiting": [/* games waiting for a second player, excluding your own */],
  "mine": [/* games you are playing in (empty when logged out) */],
  "finished": [/* recently finished games anyone can watch */]
}
```

Each list holds up to 20 game summaries, newest first. A summary is `{ id, status, players: [{ id, username }], turn, winner, version, createdAt, updatedAt }` and contains no boards.

### `POST /api/games`

Creates a game with you as the first player. Both fleets are placed randomly on the server: yours, and a spare one for whoever joins. Players can't move their ships yet.

| Status | When |
| --- | --- |
| 201 | `{ game }`, a game view (see below) |
| 401 | Not logged in |

### `GET /api/games/:id`

Returns one game as the viewer is allowed to see it.

| Status | When |
| --- | --- |
| 200 | `{ game }` |
| 400 | `:id` is not a valid id |
| 401 | Logged out, and the game isn't finished yet |
| 403 | Logged in but not a player, and the game has started |
| 404 | No such game |

### `POST /api/games/:id/players`

Joins a waiting game as the second player.

| Status | When |
| --- | --- |
| 201 | Joined: `{ game }`. The status becomes `playing`, and the first player goes first |
| 401 | Not logged in |
| 404 | No such game |
| 409 | You're already in it, or it already has two players |

### `POST /api/games/:id/shots`

Fires at one square of the opponent's board. Turns alternate after every shot.

```json
{ "x": 3, "y": 7 }
```

| Status | When |
| --- | --- |
| 201 | `{ shot: { x, y, hit, sunk }, game }`. `sunk` is the ship's name when this shot sank it, otherwise `null` |
| 400 | Coordinates missing or outside 0 to 9 |
| 401 | Not logged in |
| 403 | Not a player in this game |
| 404 | No such game |
| 409 | The game isn't in progress, it's not your turn, or you already fired at that square |

### Game views: how hidden ships stay hidden

`views.ts` is the only place a game is turned into a response. `boards` is keyed by player id:

| Viewer | What they get |
| --- | --- |
| A player | Their own board in full. The opponent's board shows only their shots and the ships that are already **sunk** (`opponentView` from arcade-core) |
| Anyone, once the game is finished | Both boards in full |
| Anyone else (a waiting game) | No boards at all |

You can confirm this in the Network tab: the opponent's unsunk ships never appear in any response.

### Other errors

| Status | When |
| --- | --- |
| 400 | The body isn't valid JSON |
| 404 | Unknown route: `{ "error": "Not found." }` |
| 409 | Two requests changed the same game at once. Every write checks the game's `version`, so the slower one is refused |
| 500 | Unexpected error. Details are logged on the server, never sent back |

## Data model (MongoDB)

| Collection | Fields |
| --- | --- |
| `users` | `email` (unique index), `username`, `passwordHash`, `createdAt` |
| `sessions` | `_id` = SHA-256 of the token, `userId`, `expiresAt` (TTL index) |
| `games` | `status` (`waiting` → `playing` → `finished`), `players` (each with `userId`, `username`, `board` {ships, shots}), `spareBoard`, `turn`, `winner`, `version`, timestamps |

## Code layout

```
src/
  index.ts          starts the server (production)
  dev.ts            starts a local MongoDB if needed, then index.ts
  app.ts            the Hono app: routes, 404 and onError
  db.ts             MongoDB connection, collection types and indexes
  auth.ts           sessions, the middleware that reads the bearer token, requireUser
  validation.ts     zod schemas for every request body and :id
  views.ts          shapes games for responses (hides unsunk ships)
  routes/auth.ts    /api/auth/*
  routes/games.ts   /api/games/*
test/api.test.ts    end-to-end tests against an in-memory MongoDB
```

## Deploy to Render

1. Create a free MongoDB Atlas cluster. Add a database user, and under Network Access allow `0.0.0.0/0`, since Render's addresses change.
2. In Render, create a **Web Service** from this repository:
   - Build command: `npm install && npm run build`
   - Start command: `npm start`
   - Environment: `MONGODB_URI` = your Atlas connection string
3. Open the service URL. `/` should answer `{"name":"arcade-api","ok":true}`.

Free Render services sleep after a period of inactivity. The first request afterwards can take up to a minute.

## Credits

Built with Hono, the MongoDB Node driver, bcrypt and zod. This README and much of the code were written with help from Claude Code (Anthropic).
