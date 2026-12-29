import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublicWebhookAddress,resolveWebhook,signWebhook } from "./webhook.js";
test("webhook rejects private, metadata, mapped, reserved and IPv6 loopback addresses",()=>{
 for(const ip of ["127.0.0.1","10.0.1.2","169.254.169.254","100.64.1.1","192.0.2.1","224.0.0.1","::1","::ffff:127.0.0.1","fc00::1","2001:db8::1"])assert.equal(isPublicWebhookAddress(ip),false,ip);
 assert.equal(isPublicWebhookAddress("8.8.8.8"),true);
 assert.equal(isPublicWebhookAddress("2606:4700::1111"),true);
});
test("mixed DNS results and unsafe HTTPS destinations are rejected without network",async()=>{
 const dns=async()=>[{address:"8.8.8.8",family:4},{address:"127.0.0.1",family:4}];
 await assert.rejects(resolveWebhook("https://example.com",dns));
 for(const url of ["http://example.com","https://user@example.com","https://example.com:8443","https://127.0.0.1","https://localhost"])await assert.rejects(resolveWebhook(url,async()=>[{address:"8.8.8.8",family:4}]));
 const result=await resolveWebhook("https://example.com/hooks",async()=>[{address:"8.8.8.8",family:4}]);
 assert.equal(result.address.address,"8.8.8.8");
});
test("webhook signature binds both timestamp and body",()=>{
 const secret="a".repeat(32);
 assert.notEqual(signWebhook(secret,"1","{}"),signWebhook(secret,"2","{}"));
 assert.notEqual(signWebhook(secret,"1","{}"),signWebhook(secret,"1","[]"));
});
