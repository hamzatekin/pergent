// One short claude call from the server, outside a task run: a prompt in, structured output out. For the
// pages that ask the model something while the reader waits (the Vinted ask), where a run directory and a
// row in the runs table would be more than the call. The flags are the runner's, for the same reasons
// (src/runner.ts): no user MCP servers or settings, no built-in tools, the subscription login, not an
// API key. With no tools claude starts no processes of its own, so the child is stopped on its own,
// not as a group.

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

/** What goes ahead of the prompt when a call has pictures: text and images, in order. */
export type Block = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

export type Ask = {
  model: string;
  effort?: "low" | "medium" | "high";
  system: string;
  prompt: string;
  /** Text and images before the prompt, sent as one stream-json message (images need it). */
  parts?: Block[];
  schema: object;
  timeoutMs?: number;
};

export async function askClaude<T>(ask: Ask): Promise<{ output: T; costUsd: number }> {
  // no-session-persistence: a one-off call has nothing to resume, and each one otherwise leaves its
  // transcript under ~/.claude/projects (on the server, the claude-home volume).
  // Images go in as a stream-json message, and claude answers stream-json input only in stream-json, whose
  // last line is the same result as the plain json output.
  const io = ask.parts?.length ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"] : ["--output-format", "json"];
  const args = ["-p", ...io, "--no-session-persistence", "--strict-mcp-config", "--setting-sources=", "--model", ask.model, "--tools", ""];
  if (ask.effort) args.push("--effort", ask.effort);
  args.push("--system-prompt", ask.system, "--json-schema", JSON.stringify(ask.schema));
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  // A neutral cwd rather than the server's checkout, which claude has no reason to see.
  const child = spawn("claude", args, { cwd: tmpdir(), env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (b) => (out += b));
  child.stderr.on("data", (b) => (err += b));
  const timer = setTimeout(() => child.kill("SIGKILL"), ask.timeoutMs ?? 90_000);
  // A child that failed to start, or died early, closes its stdin: said through `close` below instead.
  child.stdin.on("error", () => {});
  child.stdin.end(
    ask.parts?.length
      ? `${JSON.stringify({ type: "user", message: { role: "user", content: [...ask.parts, { type: "text", text: ask.prompt }] } })}\n`
      : ask.prompt,
  );
  const code = await new Promise<number | null>((done) => {
    child.on("close", done);
    child.on("error", () => done(-1));
  });
  clearTimeout(timer);
  // The result event: the whole of the json output, the last line of stream-json; found by its type, as the
  // runner does, in case a line ever follows it.
  let result: { is_error?: boolean; structured_output?: T; total_cost_usd?: number; result?: string } | undefined;
  for (const l of out.trim().split("\n").reverse()) {
    try {
      const e = JSON.parse(l);
      if (e?.type === "result") {
        result = e;
        break;
      }
    } catch {
      // Not JSON: a crash or a kill, said below with stderr.
    }
  }
  if (!result?.structured_output || result.is_error) {
    const why = result?.result || err.trim().split("\n").pop() || (code === null ? "timed out" : `exit ${code}`);
    throw new Error(`The model gave no answer: ${why.slice(0, 200)}`);
  }
  return { output: result.structured_output, costUsd: result.total_cost_usd ?? 0 };
}
