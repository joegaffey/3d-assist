import path from 'node:path';

const KIND_LABEL = {
  instruction: 'Instruction',
  feedback: 'Feedback',
  note: 'Note',
};

function fmtNumbers(values, digits = 3) {
  return values.map((n) => Number(n).toFixed(digits)).join(', ');
}

function fmtPoint(point) {
  if (!Array.isArray(point) || point.length !== 3) return null;
  return fmtNumbers(point);
}

function fmtCamera(camera) {
  if (!camera || !Array.isArray(camera.position) || !Array.isArray(camera.target)) {
    return null;
  }
  const fov = Number(camera.fov);
  return `position \`(${fmtPoint(camera.position)})\`, target \`(${fmtPoint(camera.target)})\`${
    Number.isFinite(fov) ? `, fov \`${fov.toFixed(1)}\`` : ''
  }`;
}

function quote(text) {
  return String(text)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

function firstLine(text, max = 90) {
  const line = String(text).replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Map each open comment id to the same 1-based number shown on the pins. */
export function openIndex(comments) {
  const numbers = new Map();
  let n = 0;
  for (const comment of comments) {
    if (!comment.resolved) numbers.set(comment.id, ++n);
  }
  return numbers;
}

function renderPick(comment) {
  const pick = comment.pick;
  if (!pick || (pick.type !== 'face' && pick.type !== 'vertex')) return [];
  const lines = [];
  if (pick.type === 'face') {
    lines.push(`- **Target:** GLB triangle \`${pick.faceIndex}\``);
  } else {
    const face = Number.isInteger(pick.faceIndex) ? ` on triangle \`${pick.faceIndex}\`` : '';
    lines.push(`- **Target:** GLB vertex \`${pick.vertexIndex}\`${face}`);
  }
  if (pick.vertexIndices) {
    lines.push(`- **Triangle vertices:** \`[${pick.vertexIndices.join(', ')}]\``);
  }
  if (pick.triangle) {
    const corners = pick.triangle.map((point) => `\`(${fmtPoint(point)})\``).join(' · ');
    lines.push(`- **Triangle (GLB world):** ${corners}`);
  }
  if (pick.barycentric) {
    lines.push(`- **Barycentric:** \`(${fmtNumbers(pick.barycentric, 3)})\``);
  }
  return lines;
}

function renderItem(comment, number, shotsDir) {
  const lines = [];
  const label = KIND_LABEL[comment.kind] ?? KIND_LABEL.feedback;
  const object = comment.objectName ? ` — \`${comment.objectName}\`` : '';
  lines.push(`### ${number}. [${label}]${object}`);
  lines.push('');
  lines.push(`- **ID:** \`${comment.id}\``);
  if (comment.objectName) lines.push(`- **Object:** \`${comment.objectName}\``);
  const point = fmtPoint(comment.point);
  if (point) lines.push(`- **Point (GLB world):** \`(${point})\``);
  lines.push(...renderPick(comment));
  const camera = fmtCamera(comment.camera);
  if (camera) lines.push(`- **Camera:** ${camera}`);
  if (comment.model) lines.push(`- **Model:** \`${comment.model}\``);
  if (comment.screenshot && shotsDir) {
    lines.push(`- **Screenshot:** \`${path.join(shotsDir, path.basename(comment.screenshot))}\``);
  }
  lines.push(`- **Created:** \`${comment.createdAt}\``);
  lines.push('');
  lines.push(quote(comment.text));
  lines.push('');
  return lines;
}

/**
 * Render the reviewer's open notes as Markdown. This is the agent-facing
 * contract: screenshots are absolute paths so an agent can open them directly.
 */
export function formatFeedback(
  comments,
  { generatedAt = new Date(), shotsDir = '', model = null } = {},
) {
  const ordered = [...comments].sort((a, b) =>
    String(a.createdAt).localeCompare(String(b.createdAt)),
  );
  const numbers = openIndex(ordered);
  const open = ordered.filter((comment) => !comment.resolved);
  const instructions = open.filter((comment) => comment.kind === 'instruction');
  const feedback = open.filter((comment) => comment.kind !== 'instruction');
  const resolved = ordered.filter((comment) => comment.resolved);

  const lines = [];
  lines.push('# 3D Assist feedback');
  lines.push('');
  lines.push(`_Generated ${generatedAt.toISOString()} by 3d-assist._`);
  if (model) lines.push(`_Current model: \`${model}\`_`);
  lines.push('');
  lines.push(
    '> Open items are the reviewer’s requests. Screenshot paths are absolute and',
  );
  lines.push('> can be opened with the Read tool. Apply changes with the Blender MCP');
  lines.push('> tools, then re-export the model so the viewer reloads.');
  lines.push('>');
  lines.push('> Points and triangle corners use the exported GLB world space (Y-up).');
  lines.push('');

  if (!open.length) {
    lines.push('**No open feedback.** The reviewer has not requested changes.');
  } else {
    lines.push(
      `**Open items: ${open.length}** — ${instructions.length} instruction${
        instructions.length === 1 ? '' : 's'
      }, ${feedback.length} feedback ${feedback.length === 1 ? 'item' : 'items'}.`,
    );
    lines.push('');

    if (instructions.length) {
      lines.push('## Instructions');
      lines.push('');
      for (const comment of instructions) {
        lines.push(...renderItem(comment, numbers.get(comment.id), shotsDir));
      }
    }

    if (feedback.length) {
      lines.push('## Feedback');
      lines.push('');
      for (const comment of feedback) {
        lines.push(...renderItem(comment, numbers.get(comment.id), shotsDir));
      }
    }
  }

  if (resolved.length) {
    lines.push('## Recently resolved');
    lines.push('');
    for (const comment of resolved.slice(-10).reverse()) {
      const object = comment.objectName ? ` (\`${comment.objectName}\`)` : '';
      lines.push(
        `- ${firstLine(comment.text)}${object} — resolved ${comment.updatedAt ?? comment.createdAt}`,
      );
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('');
  lines.push(
    '_Reply by updating the Blender scene, then export to `models/current.glb`._',
  );
  lines.push('');
  return `${lines.join('\n')}\n`;
}
