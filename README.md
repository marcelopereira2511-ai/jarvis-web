# Jarvis (web)

An AI assistant with a web chat UI and a tool-using backend. The backend streams
responses over websockets and can call a set of tools — web search, company
lookup, email drafting and document parsing — while the React frontend provides
the chat interface, all behind Supabase auth.

> Portfolio copy of a personal project. It is a monorepo with `backend/` and
> `frontend/`. Bring your own API keys (see each package's `.env.example`).

## Architecture

```
backend/    Node + Express + Socket.IO. OpenAI-compatible LLM, tool calls,
            routes, services and a test suite.
frontend/   React + Vite, Socket.IO client, Supabase auth.
```

## Features

- **Streaming chat** over Socket.IO between frontend and backend.
- **Tools** — web search (Firecrawl), company lookups, email drafting via the
  Google APIs, and PDF parsing.
- **Auth** — Supabase on both ends.
- **Tests** — unit, API and UI/e2e suites in the backend.

## Getting started

```bash
# backend
cd backend && npm install
cp .env.example .env        # add your own keys
npm run dev

# frontend (in another terminal)
cd frontend && npm install
cp .env.example .env
npm run dev
```

## Notes

Cleaned, standalone copy for public viewing. Removed before publishing:
environment files, both `node_modules`, assistant-config files
(`CLAUDE.md` / `AGENTS.md` and editor agent folders) and a local
`calibration-data/` folder that contained personal data. `.env.example` files
list the required variable names with no values.
