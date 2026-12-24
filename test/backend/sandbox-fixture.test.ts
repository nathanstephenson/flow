import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { fakeProvider } from "./sandbox-fixture.ts";

const keepsWriting = 'echo started; i=0; while [ $i -lt 20000 ] && : > "$LOG/$i"; do i=$((i+1)); done';

for (let run = 1; run <= 5; run++) test(`cleanup succeeds while remove stubs still write (${run})`, async (t) => {
  const f = fakeProvider(t, undefined, keepsWriting);
  await Promise.all(Array.from({ length: 4 }, () =>
    once(spawn(f.support.provider.remove[0]!, { stdio: ["ignore", "pipe", "ignore"] }).stdout, "data")));
});
