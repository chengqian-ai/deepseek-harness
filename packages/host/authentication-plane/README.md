---
description: "Authenticate browser sessions with a Plane Personal Access Token, serve the Plane login page, and manage the Host-stored Plane binding from Settings."
kind: "package-reference"
---

# @deepseek-ai/dsh-host-authentication-plane

## Summary

`@deepseek-ai/dsh-host-authentication-plane` adds Plane Personal Access Token (PAT) authentication to a DSH Web Host. Unauthenticated browser visits to `/` redirect to `/auth/plane/login`, where users submit their Plane PAT. The Host verifies the token against `GET <planeOrigin>/api/v1/users/me/` (`X-API-Key`), persists the PAT in the local credential store (Host-only), and issues an authority-bound HttpOnly Cookie registered with `ctx.connection.authentication`. Authenticated Settings clients read safe status, test the connection, rotate the PAT, or disconnect through `/api/plane-auth/*`.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `planeOrigin` | `""` | Fixed Plane HTTP(S) origin (e.g. `https://plane-dev.idadt-tech.com`). When set, locks the origin in the login page and Settings. |
| `workspaceSlug` | `""` | Optional Plane workspace slug; when set, PAT verification also checks workspace membership. |
| `cookieMaxAgeDays` | `30` | Browser session cookie lifetime in days. |
| `requestTimeoutMs` | `10000` | Timeout in milliseconds for Plane API verification calls. |
| `loginPageEnabled` | `true` | Redirect unauthenticated HTML `GET /` requests to `/auth/plane/login`. |
