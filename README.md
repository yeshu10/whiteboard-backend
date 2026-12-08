# Scibzy — Backend

Scibzy is a real-time multiplayer drawing and guessing game. This repository contains the **Node.js backend** that manages game rooms, player turns, drawing synchronization, chat-based guesses, timers, and scores.

The server exposes REST endpoints through Express and uses Socket.IO to communicate live game events to players in each room.

## Features

- Create and validate short room codes
- Join players to isolated Socket.IO rooms
- Track room participants, creator, player order, and scores
- Run multi-round games with rotating drawers
- Generate word choices across easy, medium, and hard difficulty levels
- Keep the secret word visible to the drawer while sending hints to guessers
- Synchronize drawing actions with other players in the same room
- Process chat guesses and award points based on response time
- Manage turn countdowns and advance the game when a turn ends or all guessers answer correctly
- Handle player disconnects, creator reassignment, and empty-room cleanup
- Provide REST endpoints for saving and retrieving drawing paths

## Tech stack

| Technology | Purpose |
| --- | --- |
| Node.js | JavaScript runtime |
| Express | REST API and middleware |
| Socket.IO | Real-time, room-based communication |
| MongoDB | Optional persistence for saved drawing paths |
| Mongoose | MongoDB object modeling |
| CORS | Cross-origin HTTP access |
| dotenv | Environment variable loading |

## Getting started

### Prerequisites

- Node.js (LTS recommended)
- npm
- MongoDB connection string if you want to use the drawing persistence endpoints

### 1. Clone the repository

```bash
git clone https://github.com/yeshu10/whiteboard-backend.git
cd whiteboard-backend
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Create a `.env` file in the project root:

```env
PORT=5000
MONGO_URI=mongodb://127.0.0.1:27017/scibzy
```

- `PORT` is optional; the server defaults to `5000`.
- `MONGO_URI` is optional for the in-memory multiplayer game. When it is omitted, the server starts without connecting to MongoDB. The drawing persistence endpoints require a working MongoDB connection.

Do not commit your real database credentials or other secrets.

### 4. Start the server

```bash
node server.js
```

The server listens on the configured port (default: `http://localhost:5000`).

## REST API

### Room endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/rooms/check/:roomId` | Check whether a room code has been registered or is currently active |
| `POST` | `/api/rooms/register` | Register a generated room code |

Register a room:

```http
POST /api/rooms/register
Content-Type: application/json

{
  "roomId": "A7K2P"
}
```

Example response:

```json
{
  "success": true,
  "roomId": "A7K2P"
}
```

Check a room:

```http
GET /api/rooms/check/A7K2P
```

Example response:

```json
{
  "exists": true,
  "roomId": "A7K2P"
}
```

### Drawing endpoints

The drawing router is mounted at `/api/drawings`.

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/drawings` | Save a drawing document |
| `GET` | `/api/drawings` | Retrieve saved drawing documents |

The current drawing model stores a required `path` array and a `createdAt` timestamp.

Example request:

```http
POST /api/drawings
Content-Type: application/json

{
  "path": [
    { "x": 20, "y": 30 },
    { "x": 35, "y": 45 }
  ]
}
```

## Socket.IO events

The client and server communicate using the following event names.

### Client → server

| Event | Purpose |
| --- | --- |
| `checkRoom` | Validate a room code using a Socket.IO acknowledgement callback |
| `registerRoom` | Register a generated room code |
| `joinRoom` | Join or create a game room and register a player |
| `startGame` | Start a game with the requested number of rounds |
| `restartGame` | Reset the current room for another game |
| `selectWord` | Submit the selected word as the current drawer |
| `sendMessage` | Send a chat message or a word guess |
| `draw` | Broadcast a freehand drawing action |
| `shape` | Broadcast a shape action |
| `fill` | Broadcast a canvas fill action |
| `text` | Broadcast text placed on the canvas |
| `clear` | Clear the current canvas |
| `undo` | Remove the latest recorded canvas action |

### Server → client

| Event | Purpose |
| --- | --- |
| `roomError` | Notify a client that a room cannot be joined |
| `roomState` | Send the current players, game state, round, drawer, hint, and timer state |
| `userJoined` / `userLeft` | Notify players when someone joins or leaves |
| `canvasHistory` | Send the current recorded canvas actions |
| `turnStarted` / `yourTurn` | Announce a new turn and provide word options to the drawer |
| `gameStarted` | Announce that the game has started |
| `wordSelected` | Send the full word to the drawer and a masked hint to guessers |
| `draw` / `shape` / `fill` / `text` | Deliver drawing updates to other players |
| `clear` | Notify clients that the canvas was cleared |
| `timerUpdate` | Broadcast the remaining turn time |
| `newMessage` | Deliver chat, correct-guess, or system messages |
| `correctGuess` | Announce a correct guess and updated scores |
| `roundEnded` | Announce the end of a round |
| `gameEnded` | Send the final player scores |

## Game flow

1. A client registers a generated room code and joins the room.
2. Other players join using that code.
3. A player starts the game once at least two participants are present.
4. The backend selects the current drawer and sends word options to that player.
5. The drawer selects a word. The backend sends the full word only to the drawer and a masked hint to the other players.
6. The drawer's canvas actions are broadcast to the room. Other players submit guesses through chat.
7. Correct guesses earn points, with faster guesses receiving more points. The drawer also receives points based on the number of correct guesses.
8. The backend advances to the next drawer and round, then emits the final scores when the game is complete.

## Project structure

```text
.
├── server.js
├── routes/
│   └── drawingRoutes.js
├── models/
│   └── Drawing.js
├── package.json
└── .env
```

## Important implementation notes

- **Room state is currently in memory.** Active rooms, players, scores, timers, and drawing history are held in server-side data structures. They are not persisted as complete game sessions in MongoDB.
- **Room state is temporary.** Empty rooms are removed, and in-memory game state is lost when the server process restarts.
- **MongoDB is optional for startup.** It is used by the drawing save/retrieve API, not as persistent storage for the live game state.
- **Production deployment:** configure CORS with the intended frontend origin rather than leaving unrestricted origins enabled. Use secure environment variables for database credentials.

## Frontend

The React client is maintained separately:

[Scibzy Frontend](https://github.com/yeshu10/whiteboard-frontend)

## Contributing

1. Fork the repository.
2. Create a feature branch.
3. Keep changes focused and test the affected flows.
4. Open a pull request describing the change.

---

Built to power real-time drawing, guessing, and multiplayer game sessions.
