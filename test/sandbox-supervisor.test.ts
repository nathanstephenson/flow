import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { sandboxSupervisorSource } from "../src/isolation/sandbox-supervisor.ts";

const supervised = (argv: string[]) => spawn(process.execPath, ["-e", sandboxSupervisorSource, "--", ...argv], { stdio: ["pipe", "pipe", "pipe"] });
const running = (tag: string) => spawnSync("pgrep", ["-f", `^sleep ${tag}`], { encoding: "utf8" }).stdout.trim();
const exited = (child: ReturnType<typeof spawn>) => new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));

test("passes bytes and the exit code through", async () => {
  const input = randomBytes(4 * 1024 * 1024);
  const child = supervised(["sh", "-c", "cat; exit 7"]);
  const chunks: Buffer[] = [];
  child.stdout!.on("data", (chunk: Buffer) => chunks.push(chunk));
  child.stdin!.end(input);
  assert.equal(await exited(child), 7);
  assert.ok(Buffer.concat(chunks).equals(input));
});

for (const [index, stop] of (["stdin close", "command exit", "stdout close", "SIGTERM"] as const).entries()) {
  test(`stops normal, setsid and detached children on ${stop}`, { skip: process.platform !== "linux" }, async (context) => {
    const tag = `${3001 + index}${process.pid % 1000}`;
    const tail = { "stdin close": "cat >/dev/null", "command exit": "sleep 1", "stdout close": "trap '' PIPE; while :; do echo x; sleep 0.1; done 2>/dev/null", SIGTERM: "cat >/dev/null" }[stop];
    const script = `sleep ${tag}1 & setsid sleep ${tag}2 & (sleep ${tag}3 &); ${tail}`;
    const bystander = spawn("sleep", [`${tag}9`], { stdio: "ignore" });
    context.after(() => bystander.kill());
    const child = supervised(["sh", "-c", script]);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(running(tag).split("\n").filter(Boolean).length, 4);
    if (stop === "stdin close") child.stdin!.end();
    if (stop === "stdout close") child.stdout!.destroy();
    if (stop === "SIGTERM") child.kill("SIGTERM");
    await exited(child);
    assert.equal(running(`${tag}[123]`), "");
    assert.notEqual(running(`${tag}9`), "");
  });
}
