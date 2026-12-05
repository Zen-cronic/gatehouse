# Architecture

<Two or three sentences: the main job of the system and its shape (for example, a web app with an API, a worker and one database).>

## Context

```mermaid
flowchart LR
  user([User]) -->|uses| app[<System name>]
  app -->|sends email| email[(Email provider)]
  app -->|reads and writes| db[(Database)]
```

## Containers and modules

```mermaid
flowchart TB
  subgraph system[<System name>]
    web[Web app] -->|HTTPS JSON| api[API]
    api -->|SQL| db[(Postgres)]
    api -->|enqueue| queue[(Queue)]
    worker[Worker] -->|dequeue| queue
    worker -->|SQL| db
  end
```

| Part | Job | Code | Stores |
|---|---|---|---|
| Web app | <one sentence> | `web/` | nothing |
| API | <one sentence> | `api/` | users, orders in Postgres |
| Worker | <one sentence> | `worker/` | job results |

## Main flow

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web app
  participant A as API
  participant D as Database
  U->>W: Submit form
  W->>A: POST /api/orders
  A->>D: Insert order (one transaction)
  A-->>W: 201 Created
  W-->>U: Confirmation
```

## Boundaries

- Trust boundary: <where untrusted input enters and where it is validated>
- Data leaving the system: <which services receive which data>
- Secrets: read from environment variables at start; see the README configuration table.
