import assert from "node:assert/strict";
import { test } from "node:test";
import { createPublicRetriever, publicEvidence } from "../src/topic-research.ts";

const page = { key: "fixtures", label: "Public fixture", url: "https://www.iana.org/help/example-domains" };
const signal = AbortSignal.timeout(4_000);
const publicAddress = "8.8.8.8";

test("retrieval resolves only registered pages, fails closed on nonpublic DNS and pins the address", async () => {
  for (const address of ["127.0.0.1", "169.254.169.254", "10.0.0.3", "100.65.0.1", "::1", "::ffff:10.0.0.3"]) {
    const fetch = createPublicRetriever([page], {
      resolve: async () => [publicAddress, address],
      request: async () => assert.fail("No socket may be opened after a prohibited DNS answer."),
    });
    await assert.rejects(fetch(page, () => true, signal), /DNS target/);
  }
  let connected = false;
  const fetch = createPublicRetriever([page], {
    resolve: async (hostname) => {
      assert.equal(hostname, "www.iana.org");
      return [publicAddress];
    },
    request: async (url, address) => {
      assert.equal(url.href, page.url);
      assert.equal(address, publicAddress);
      connected = true;
      return { type: "text/html", bytes: Buffer.from("<title>Official</title><p>Public evidence.</p><script>hidden()</script>") };
    },
  });
  await assert.rejects(fetch({ ...page, url: "https://www.iana.org/help/private" }, () => true, signal), /not authorized/);
  assert.equal(connected, false);
  const snapshot = await fetch(page, () => true, signal);
  assert.equal(snapshot.title, "Official");
  assert.equal(snapshot.text, "Public evidence.");
  assert.equal(snapshot.finalUrl, page.url);
  assert.match(publicEvidence(JSON.stringify(snapshot)).id, /^web-[a-f\d]{64}$/);
});

test("blocked redirects and revocation never send the next request", async () => {
  const later = { ...page, key: "later", url: "https://www.iana.org/domains/reserved" };
  let calls = 0;
  for (const target of ["https://www.iana.org/elsewhere", "http://www.iana.org/domains/reserved",
    "https://127.0.0.1/", later.url + "?private=value", later.url]) {
    const fetch = createPublicRetriever([page, later], {
      resolve: async () => [publicAddress],
      request: async () => { calls++; return { redirect: target }; },
    });
    const authorized = () => target !== later.url || calls === 0;
    await assert.rejects(fetch(page, authorized, signal), /not authorized/);
    assert.equal(calls, 1);
    calls = 0;
  }
});
