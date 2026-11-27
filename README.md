# 3D Assist

A three.js review viewer and feedback server for a Blender MCP loop.

A reviewer opens a GLB in the browser, clicks the model to pin a note, and the
note is written to `FEEDBACK.md` with its world-space point, camera state and a
screenshot. An agent reads that file, applies the changes through Blender MCP,
re-exports `models/current.glb`, and the viewer hot-reloads over SSE.

No bundler. The Node server serves the web app, the three.js modules from
`node_modules`, the models, and the screenshots.

Agent operating instructions are in [AGENTS.md](AGENTS.md).

## Quick start

```bash
npm install
npm run export-sample   # builds models/sample.glb with Blender + Xvfb
npm start               # http://<this-host>:3001
```

Open <http://127.0.0.1:3001>, or `http://<lan-ip>:3001` from another machine
on the LAN. Click the model to add a note. Drag to orbit and scroll to zoom.
Use the upload button or drop a model onto the viewer to add a `.glb`/`.gltf`.
Notes, screenshots, and the active model survive restarts.

To review a live Blender scene, start the Blender bridge and export to
`models/current.glb`:

```bash
npm run blender
# in Blender / via MCP:
# bpy.ops.export_scene.gltf(filepath=".../models/current.glb", export_format="GLB")
```

The viewer watches `models/` recursively and reloads the current model when it
changes. The active camera is preserved on reload; use **Fit view** to reframe.

## Inspecting geometry

The viewport toolbar has three picking modes and a wireframe toggle:

- **Surface (1)** — anchor at the clicked point, as before.
- **Face (2)** — target the clicked GLB triangle. Hovering highlights it.
- **Vertex (3)** — snap to the nearest vertex of the clicked triangle.
- **Wireframe (W)** — toggle an edge overlay for the loaded model.

Face notes store the GLB face index, the triangle's three vertex indices,
the triangle's world-space corner positions and barycentric coordinates.
Vertex notes store the GLB vertex index plus its containing triangle.

These indices refer to the **exported GLB mesh**, not Blender's object/mesh
indices, and they change when geometry is split or re-exported. The world-space
point and triangle corners are the durable spatial references for the agent.
Coordinates in `FEEDBACK.md` use the GLB world space (Y-up).

## Uploading models

Click the upload button next to the model picker, or drag a file onto the
viewer. Uploads go into `models/` and the new model is selected immediately.
Re-uploading the same filename asks before replacing it.

`.glb` is recommended because it is self-contained. A `.gltf` upload must embed
its buffers/images as data URIs; sidecar `.bin` or texture files are not
uploaded.

The upload API is a raw-body POST:

```bash
curl --data-binary @models/sample.glb \
  'http://127.0.0.1:3001/api/models?name=uploaded.glb'
```

Add `&overwrite=1` to replace an existing file.

## Review workflow

1. The agent reads `FEEDBACK.md` (or runs `npm run feedback`).
2. Each open note includes:
   - kind (`instruction`, `feedback`, or `note`)
   - reviewer text
   - object name and world-space anchor point
   - camera position, target and FOV
   - an absolute path to the screenshot
   - optional geometry target: GLB triangle/vertex index, triangle corner
     positions and barycentric coordinates
3. The agent makes changes with the Blender MCP tools.
4. The agent exports `models/current.glb`; the browser reloads it.
5. The reviewer can **Edit** an unresolved note. Saving changes its revision,
   so it becomes pending for the agent again.
6. The reviewer resolves notes in the sidebar when satisfied.

`FEEDBACK.md` is generated atomically after every change. Open notes are
numbered identically to the pins in the viewer.

The viewer also reports live changes: a model re-export flashes the stage and
model picker with a toast, and incoming note changes flash the affected card
and show an **Updated** activity pill. Local actions get their own toast.

## Agent queue

The server coordinates a single-agent (or multi-agent) review queue without
coupling to any harness. A note is claimed with a lease, handled in the agent's
existing session, and completed only if the exported GLB actually changed.

```bash
npm run feedback -- --next --wait --owner my-agent
npm run feedback -- --complete <claimId> --summary "Separated the wheel"
npm run feedback -- --release <claimId>
npm run feedback -- --undo <commentId> --confirm
npm run feedback -- --agent-state
```

- `--next` returns JSON with `claim`, `note`, and an absolute `screenshotPath`.
- `--wait` long-polls for work (default 25s when used after `--next`).
- `--complete --status done` is rejected unless the model hash changed.
  `blocked` and `skipped` record the outcome without requiring an export.
- Claims expire after `--lease` seconds (default 900) and return to the queue.
- Each claim snapshots the model before the agent edits it. A handled note gets
  an **Undo** button when that snapshot exists.
- Undo restores the pre-claim model. If later handled notes changed the same
  model, undo reverts those too; pass `--confirm` (or confirm in the viewer).
- Notes remain open after completion; the reviewer resolves them.
- Note revisions are `id + updatedAt`; editing a claimed note invalidates the
  old claim.

The viewer shows **Agent working**, **Handled**, **Blocked**, and **Skipped**
badges from this state and announces agent activity over SSE.

### Starting the loop

The loop is not a daemon; it runs inside one agent session. Send the agent:

```text
Run the 3d-assist review loop until no claims remain.
Use: npm run feedback -- --next --wait 25 --owner <harness>
Apply each note in Blender via MCP, export the referenced model,
then complete the claim with --complete <claimId> --summary "...".
Leave notes open for reviewer verification. Do not start another agent session
or a watcher; if a note is already implemented but open, ask me to resolve it.
```

The agent repeats claim → edit → export → complete until `--next` returns
`claim: null`. Detailed agent rules live in [AGENTS.md](AGENTS.md).

## Model parts

The sidebar lists every mesh in the active GLB under **Model parts**. Click a
part to select it and draw a teal wireframe overlay on it; use the eye button to
show or hide it. **Show all** restores every part. Selection and visibility are
kept when the same model is re-exported, so a hidden wheel stays hidden through
an agent update.

## Blender bridge

The Blender MCP addon refuses to start in `--background` mode, so
`scripts/blender-headless.sh` launches a real Blender UI under Xvfb, enables the
`blender_mcp` addon, and lets its auto-start timer bring up the socket bridge on
`127.0.0.1:9876`.

Requirements:

- Blender on `PATH` (or set `BLENDER=/path/to/blender`)
- `xvfb-run` / `Xvfb`
- the Blender addon from `uvx mcp-for-blender install-addon`

```bash
npm run blender                 # bridge only
npm run blender -- scene.blend  # open a file first
npm run export-sample           # run a Python script under the same Xvfb setup
```

Useful environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `BLENDER_MCP_PORT` | `9876` | bridge port |
| `BLENDER_MCP_HOST` | `127.0.0.1` | bridge bind address |
| `BLENDER_MCP_ADDON` | `blender_mcp` | addon module name |
| `BLENDER_GPU_BACKEND` | `opengl` | `opengl` or `vulkan` |
| `BLENDER` | `blender` | Blender executable |

The MCP client entry should run `uvx mcp-for-blender`; the bridge it talks to is
the one the headless Blender instance exposes on port 9876. An opencode entry
looks like this:

```json
{
  "mcp": {
    "blender": {
      "type": "local",
      "command": ["uvx", "mcp-for-blender", "--host", "127.0.0.1", "--port", "9876"],
      "enabled": true
    }
  }
}
```

## Server

```bash
npm start        # node server/index.mjs
npm run dev      # restart on backend changes
npm test         # node:test store/feedback tests
```

Environment variables for the server:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | HTTP port |
| `HOST` | `0.0.0.0` | bind address (all interfaces) |
| `BLENDER_HOST` | `127.0.0.1` | bridge host shown in the viewer |
| `BLENDER_PORT` | `9876` | bridge port |

### HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | server, Blender bridge and model counts |
| `GET` | `/api/state` | models, comments, active model |
| `GET` | `/api/models` | model list |
| `POST` | `/api/models?name=foo.glb[&overwrite=1]` | upload a raw GLB/GLTF body |
| `GET` | `/api/agent/state` | pending, working, and handled agent queue state |
| `GET` | `/api/agent/next?wait=25&lease=900&owner=...` | claim the next note |
| `POST` | `/api/agent/claims/:id/complete` | complete/reject a claimed note |
| `POST` | `/api/agent/claims/:id/release` | return a claim to the queue |
| `POST` | `/api/agent/comments/:id/undo` | restore the pre-claim model snapshot |
| `POST` | `/api/comments` | add a note (`text`, `kind`, `point`, `camera`, `model`, `screenshot`) |
| `PATCH` | `/api/comments/:id` | change `resolved`, `text` or `kind` |
| `DELETE` | `/api/comments/:id` | delete a note and its screenshot |
| `POST` | `/api/active-model` | set the model shown in `FEEDBACK.md` |
| `GET` | `/api/feedback` | generated Markdown |
| `POST` | `/api/reload` | broadcast a model-list refresh |
| `GET` | `/api/events` | SSE: `comments`, `models`, `ping` |

Static routes: `/` (web app), `/vendor/three/`, `/vendor/addons/`,
`/models/`, `/shots/`. Everything else under `web/` is served directly.

## Feedback CLI

For agents that should not read files directly:

```bash
npm run feedback
npm run feedback -- --json
npm run feedback -- --watch --interval 1000
npm run feedback -- --url http://127.0.0.1:3001
npm run feedback -- --file ./FEEDBACK.md
```

If the server is down, the markdown command falls back to the local
`FEEDBACK.md`; `--json` falls back to `.data/comments.json`.

## Security

This is a local review tool with no authentication. It binds to `0.0.0.0` by
default so a reviewer on the LAN can reach it. Only run it on a trusted network,
or set `HOST=127.0.0.1` and use a tunnel. Uploaded files are written directly to
`models/`.

## Files and limits

```
models/                 GLB/GLTF files (sample.glb is generated)
web/                    index.html, styles.css, main.js
server/                 HTTP server, store, feedback renderer
scripts/                sample scene, Xvfb Blender launcher, feedback CLI
test/                   node:test suite
.data/comments.json     persisted notes and active model
.data/shots/            screenshots (PNG, JPEG or WebP)
FEEDBACK.md             generated agent-facing summary
```

- Note text is capped at 4000 characters.
- Screenshots are saved from data URLs and capped at 8 MB.
- Uploaded models are capped at 256 MB. Uploads are written atomically and
  validated as GLB or self-contained glTF.
- Coordinates and camera values are rounded before storage.
- Model files and `.data/` are gitignored; `FEEDBACK.md` is generated.

## Sample scene

`scripts/make-sample.py` builds a small studio scene with a beveled cube,
sphere, cylinders, tori and a cone on a display base, then exports
`models/sample.glb`. It runs under the same Xvfb/Blender launcher as the MCP
bridge:

```bash
npm run export-sample
```

Pass a different output path after `--`:

```bash
scripts/blender-headless.sh --python scripts/make-sample.py -- /tmp/other.glb
```

## Verification

```bash
npm test
```

The suite covers validation, screenshot storage, sanitization, updates,
deletion, active-model persistence and the generated Markdown contract.
