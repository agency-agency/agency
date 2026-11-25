// Derived from devswha/ovis@741a7f1d (MIT), server/approvals/relay.ts
// Changed: plain Node ESM with no dependencies and no types (Bun.stdin to process.stdin, import.meta.main to a path
// check); the seal label says factory-floor; the preload guard also reads NODE_OPTIONS and Node's loader flags; a
// usage error exits 1, never 2 (Claude reads a hook's exit 2 as a deny). The hub (src/hub.ts) imports this file's
// wire functions, so both sides share one copy of them.
/**
 * `<node> approval-relay.mjs --socket <hub.sock> --launch-file <key file>`: the command an agent the floor starts runs
 * for each approval its hook asks (src/hub.ts). It sends the event on stdin to the hub at the socket and prints the
 * hub's answer. No hub, a refusal, an answer not sealed with this launch's key, or any other failure prints nothing and
 * exits 0, which the agent reads as no decision: its own dialog stands. It has no time limit of its own; the agent's
 * hook timeout ends it.
 *
 * The key is read from its file (0600, in the hub's 0700 folder), never from the command line: Claude Code writes a
 * hook's command and arguments into its transcript and its compact summary (2.1.330), where the key would be readable.
 * A key file that cannot be read is no hub: nothing printed.
 *
 * The key never goes over the wire. The request carries the key's digest and the event sealed with the key (AES-GCM),
 * and the answer comes back sealed with it, bound to the request's nonce: a listener at the address that does not hold
 * the key (another process, once the floor stopped) can neither read the command nor answer it.
 *
 * Wire, one JSON line each way:
 *   -> {"launch": sha256hex(key), "nonce": <32 hex>, "sealed": base64(iv12 + AES-256-GCM(event) + tag16)}
 *   <- {"sealed": base64(iv12 + AES-256-GCM(answer) + tag16)}          (answer "" or "{}" = no decision)
 *   sealing key = HMAC-SHA256(key, "factory-floor approvals seal"); AAD = JSON.stringify([side, nonce])
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";

/** The most of a line either side sends: an event, sealed and encoded, and its envelope. */
export const LINE_MAX = 2 * 1024 * 1024;
/** What the sealing key is derived under: a key of its own, apart from the digest that names the launch. */
export const SEAL_LABEL = "factory-floor approvals seal";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export const keyDigest = (key) => createHash("sha256").update(key).digest("hex");
export const newNonce = () => randomBytes(16).toString("hex");
export const isNonce = (value) => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);

const sealingKey = (key) => createHmac("sha256", key).update(SEAL_LABEL).digest();
/** What a sealed text is bound to: which side sent it, in which exchange. */
const boundTo = (side, nonce) => Buffer.from(JSON.stringify([side, nonce]));

export function seal(key, side, nonce, text) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", sealingKey(key), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(boundTo(side, nonce));
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64");
}

/** The text sealed under this key, side and nonce, or null for anything else. */
export function unseal(key, side, nonce, sealed) {
  if (typeof sealed !== "string") return null;
  const bytes = Buffer.from(sealed, "base64");
  if (bytes.length < IV_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", sealingKey(key), bytes.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(boundTo(side, nonce));
    decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
    return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES, bytes.length - TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** One JSON object per line, or null for a line that is not one. */
export function lineObject(line) {
  try {
    const value = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function relayOptions(argv) {
  const value = (name) => {
    const at = argv.indexOf(name);
    return at >= 0 && typeof argv[at + 1] === "string" && argv[at + 1] !== "" ? argv[at + 1] : null;
  };
  const socket = value("--socket"), launchFile = value("--launch-file");
  return socket === null || launchFile === null ? null : { socket, launchFile };
}

const PRELOAD = /^(?:-r|--require|--import|--loader|--experimental-loader)(?:=|$)/;

/**
 * Whether Node was told to load a module before this one, by its own flags or by NODE_OPTIONS: code from wherever the
 * agent runs the hook. Such a run answers nothing. Node reads no project file by itself (no .env without --env-file,
 * no node.config.json without --experimental-default-config-file), so a project folder cannot add a preload.
 */
export const preloaded = (execArgv, nodeOptions = "") =>
  execArgv.some((arg) => PRELOAD.test(arg)) || nodeOptions.split(/\s+/).some((arg) => PRELOAD.test(arg.replace(/^["']/, "")));

/** The hub's answer to `event`, unsealed, or null for none. */
export function relay(address, key, event) {
  const nonce = newNonce();
  return new Promise((resolve) => {
    let received = "";
    let done = false;
    const finish = (answer) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(answer);
    };
    const socket = connect(address);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify({ launch: keyDigest(key), nonce, sealed: seal(key, "request", nonce, event) })}\n`));
    socket.on("data", (chunk) => {
      received += chunk;
      if (received.length > LINE_MAX) return finish(null);
      const end = received.indexOf("\n");
      if (end < 0) return;
      finish(unseal(key, "answer", nonce, lineObject(received.slice(0, end))?.["sealed"]));
    });
    socket.on("error", () => finish(null));
    socket.on("close", () => finish(null));
  });
}

/** stdin as UTF-8, or null once it passes LINE_MAX bytes (a request the hub would refuse anyway). */
async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > LINE_MAX) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function runApprovalRelay() {
  if (preloaded(process.execArgv, process.env["NODE_OPTIONS"] ?? "")) return;
  const options = relayOptions(process.argv.slice(2));
  if (options === null) {
    // stdout stays empty and the exit is not 2, which Claude Code would read as a deny: its own dialog stands
    process.stderr.write("usage: approval-relay.mjs --socket <hub.sock> --launch-file <key file>\n");
    process.exitCode = 1;
    return;
  }
  let key;
  try { key = readFileSync(options.launchFile, "utf8"); } catch { return; }
  if (key === "") return;
  let event;
  try { event = await readStdin(); } catch { return; }
  if (event === null) return;
  const answer = await relay(options.socket, key, event);
  if (answer !== null) process.stdout.write(answer);
}

/** Whether this file is the program node was started with, not a module the hub imported. */
function isMain() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) await runApprovalRelay().catch(() => undefined);
