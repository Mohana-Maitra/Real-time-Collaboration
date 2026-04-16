# Real-time Collaboration Platform

A basic real-time collaboration app where multiple users can edit shared documents simultaneously.

## Features

- Frontend-only registration/login (demo stored in your browser)
- Create and list documents
- Real-time collaborative editing between tabs (same browser/origin) using `BroadcastChannel`
- Save document snapshots as versions
- View version history and revert to previous versions
- Share documents with other registered users (demo permissions stored locally)

## Tech Stack

- Frontend: HTML, CSS, vanilla JavaScript
- Storage: `localStorage` (documents + versions) and `sessionStorage` (current tab's user)

## Run Locally

1. Start the frontend server:

   ```bash
   node frontend-server.js
   ```

3. Open:

   [http://localhost:3001](http://localhost:3001)

## Notes

- This is a frontend-only demo: data is stored in your browser, and "auth" is not secure.
- Real-time collaboration works across multiple tabs/windows of the same site (because it uses `BroadcastChannel`).
