# AGENTS.md

Instructions for agents working on 3d-assist or using it in a Blender review
loop.

## What this project is

3d-assist is a three.js review viewer plus a Node feedback server. A reviewer
clicks a GLB to pin notes; the server stores them in `.data/` and writes the
agent-facing `FEEDBACK.md`. The agent reads that file, edits Blender through the
Blender MCP tools, re-exports the model, and the viewer reloads over SSE.

Start with `README.md` for the user-facing setup. This file is the operating
contract for agents.

## Check first

Do not start a second server blindly:

```bash
curl -s http://127.0.0.1:3001/api/health
```

If it responds, use the running server. If not, start it on demand.

## Run the viewer on demand

```bash
cd /path/to/3d-assist
npm start
```

Defaults are `HOST=0.0.0.0`, `PORT=3001`, so the viewer is reachable at
`http://<lan-ip>:3001` on a trusted network. For a one-off background process:

```bash
cd /path/to/3d-assist
nohup node server/index.mjs > /tmp/3d-assist.log 2>&1 &
echo $! > /tmp/3d-assist.pid
```

Stop it with:

```bash
kill $(cat /tmp/3d-assist.pid)
```

Do not create or enable a persistent systemd service unless the user explicitly
asks for one. Never kill a viewer process the user is actively using without
checking first.

## Blender bridge

The Blender MCP addon refuses `--background`, so the bridge runs a real Blender
UI under Xvfb:

```bash
cd /path/to/3d-assist
npm run blender
```

It enables the `blender_mcp` addon and listens on `127.0.0.1:9876`. Verify with
`/api/health` (`blender.online`). The matching MCP client entry is:

```json
{ "command": ["uvx", "mcp-for-blender", "--host", "127.0.0.1", "--port", "9876"] }
```

If the addon is missing, ask the user to run
`uvx mcp-for-blender install-addon`.

## Review loop

Use the agent queue from the existing session. Do not spawn another agent
session, launch a watcher/systemd unit, use `opencode run`, or couple this
project to a particular harness.

Start the loop only when the user asks. Then repeatedly claim, work, complete,
and claim again until `--next` returns `claim: null`. If a note is already
implemented but still open, ask the reviewer to resolve it rather than redoing
the change.

1. Claim work:

   ```bash
   npm run feedback -- --next --wait 25 --owner <harness>
   ```

   The JSON response contains `claim`, `note`, and an absolute
   `screenshotPath`. If `claim` is `null`, there is no pending work.
   Read `FEEDBACK.md` or `npm run feedback` if you need the full queue.

2. Work through open items. Instructions come first, then feedback. Use the
   object name, world-space point, camera state, screenshot, and optional
   triangle/vertex target to locate the change. If the reviewer edits a note,
   its revision changes and any previous handling no longer applies; treat it
   as pending work again.

3. Apply changes with the Blender MCP tools (`get_scene_info`,
   `execute_blender_code`, etc.). Prefer non-destructive edits and keep object
   names stable unless the user asks for a split/rename.

4. Export the result to the model being reviewed, normally the `model` named in
   the note (`models/current.glb` for the default workflow):

   ```python
   import os
   import bpy

   repo = "/absolute/path/to/3d-assist"
   bpy.ops.export_scene.gltf(
       filepath=os.path.join(repo, "models", "current.glb"),
       export_format="GLB",
       use_selection=False,
       export_apply=True,
   )
   ```

   The viewer watches `models/` and reloads over SSE. If it does not, call
   `POST /api/reload` or ask the reviewer to press the reload button.

5. Complete the claim:

   ```bash
   npm run feedback -- --complete <claimId> --summary "What changed"
   ```

   `done` is rejected if the model hash did not change. If completion returns
   `409`, confirm you exported the correct model; do not mark it done. If the
   change cannot be made, use `--status blocked` or `--status skipped`; to retry
   later, use `--release <claimId>`. The note stays open for reviewer
   verification.

6. Repeat from step 1 while claims are returned. Stop when `--next` returns
   `claim: null`. Inspect the queue with:

   ```bash
   npm run feedback -- --agent-state
   ```

7. If the reviewer rejects an edit, undo that note:

   ```bash
   npm run feedback -- --undo <commentId> --confirm
   ```

   This restores the model snapshot taken when the note was claimed. Undo can
   also revert later notes that changed the same model, so check the response.
   Re-import the restored GLB into Blender before continuing. The viewer keeps
   an **Undo** button on handled notes with a snapshot.

8. Resolve a note only after the reviewer confirms, or leave it open. Via API:

   ```bash
   curl -X PATCH http://127.0.0.1:3001/api/comments/<id> \
     -H 'content-type: application/json' \
     -d '{"resolved":true}'
   ```

   Do not delete notes or screenshots unless the user asks.

## Feedback contract

Each open note can include:

- `kind`: `instruction`, `feedback`, or `note`
- `text`
- `objectName`
- `point`: anchor in exported GLB world space
- `camera`: position, target, fov
- `model`: filename the note belongs to
- `screenshot`: absolute path in `FEEDBACK.md`
- `pick`: optional face/vertex targeting data

`FEEDBACK.md` is generated. Do not edit it or `.data/comments.json` by hand;
change notes through the API or viewer.

## Geometry targets

When the reviewer uses Face or Vertex mode, a note includes:

- GLB face index and/or vertex index
- the containing triangle's three vertex indices
- the triangle's world-space corner positions
- barycentric coordinates for face picks

Those indices refer to the exported GLB mesh, not Blender mesh indices. They
become invalid after splitting, welding, or re-exporting geometry. Use the
world-space point, triangle corners, object name, and screenshot as the durable
spatial references.

## Coordinates

Points and triangle corners use the exported GLB world space (Y-up). Blender is
Z-up. If you copy literal coordinates into Blender, the usual default glTF
export mapping is:

```text
Blender (x, y, z) = GLB (x, -z, y)
```

Treat this as an approximation: non-default export axes or root transforms can
change it. Prefer locating the object/region by name and screenshot, then use
the coordinates to disambiguate.

## Key API

- `GET /api/feedback` — generated Markdown (agent contract)
- `GET /api/state` — models, comments, active model
- `PATCH /api/comments/:id` — resolve/reopen or edit text
- `POST /api/reload` — broadcast a model refresh
- `GET /api/events` — SSE (`comments`, `models`, `ping`)

## Guardrails

- `.data/`, `FEEDBACK.md`, `node_modules/`, `.env*`, and uploaded/working models
  are gitignored. Do not commit them.
- Never commit credentials, tokens, or screenshots.
- Do not expose the server publicly: it has no authentication.
- Keep model transform/origin stable between reviews; otherwise stored pins
  drift relative to the geometry.
- Run `npm test` after changing server or viewer behavior.
