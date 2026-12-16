import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../proxy";

test("pages give Next and the browser the same fresh script policy", () => {
  const nonces = new Set<string>();
  for (const path of ["/", "/login", "/listings/2", "/admin", "/admin"]) {
    const response = proxy(new NextRequest(`https://example.test${path}`, {
      headers: { "Content-Security-Policy": "default-src *" },
    }));
    const policy = response.headers.get("content-security-policy");
    assert.ok(policy);
    assert.equal(response.headers.get("x-middleware-request-content-security-policy"), policy);
    const nonce = /'nonce-([A-Za-z0-9+/]+)'/.exec(policy)?.[1];
    assert.ok(nonce && Buffer.from(nonce, "base64").length >= 16);
    assert.ok(!nonces.has(nonce));
    nonces.add(nonce);
    const scripts = policy.split("; ").find(d => d.startsWith("script-src "));
    assert.ok(scripts && scripts.includes("'strict-dynamic'"));
    assert.ok(!scripts.includes("'unsafe-inline'"));
    if (process.env.NODE_ENV !== "development") assert.ok(!scripts.includes("'unsafe-eval'"));
    for (const directive of ["base-uri", "object-src", "frame-ancestors", "script-src-attr"]) {
      assert.ok(policy.includes(`${directive} 'none'`));
    }
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
});

test("page policies leave media sandbox headers to the file handler", () => {
  const response = proxy(new NextRequest("https://example.test/api/listing-media/example.jpg"));
  assert.equal(response.headers.get("content-security-policy"), null);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});
