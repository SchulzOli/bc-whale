import assert from "node:assert/strict";
import { test } from "node:test";
import { generatePassword, protectSecret, unprotectSecret } from "./secrets.js";

test("generated passwords have the requested length, every character class and no ambiguous characters", () => {
  for (const length of [20, 12, 64]) {
    for (let i = 0; i < 200; i++) {
      const password = length === 20 ? generatePassword() : generatePassword(length);
      assert.equal(password.length, length);
      assert.match(password, /[A-Z]/);
      assert.match(password, /[a-z]/);
      assert.match(password, /[2-9]/);
      assert.match(password, /[!#%+\-_=]/);
      assert.match(password, /^[A-HJ-NP-Za-km-z2-9!#%+\-_=]+$/, "no I, O, l, 0, 1 or shell-hostile characters");
    }
  }
});

test("generated passwords are not repeated and do not keep the character classes in a fixed position", () => {
  const passwords = Array.from({ length: 200 }, () => generatePassword());
  assert.equal(new Set(passwords).size, passwords.length);
  assert.ok(new Set(passwords.map((password) => /[A-Z]/.test(password[0]))).size > 1, "first character is not always upper case");
});

test("secret storage refuses to run without DPAPI instead of falling back to plain text", { skip: process.platform === "win32" }, async () => {
  await assert.rejects(protectSecret("s3cret"), /DPAPI secret storage is only available on Windows/);
  await assert.rejects(unprotectSecret("blob"), /DPAPI secret storage is only available on Windows/);
});

test("secrets survive a DPAPI round trip and are not stored as plain text", { skip: process.platform !== "win32" }, async () => {
  const blob = await protectSecret("s3cret-$-value");
  assert.ok(!blob.includes("s3cret"));
  assert.equal(await unprotectSecret(blob), "s3cret-$-value");
});
