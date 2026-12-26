# vendored linejs (ticket-relation, temporary pin)

Copy of `packages/linejs/base` and `packages/types` from
[piloking/linejs](https://github.com/piloking/linejs) branch
`ticket-relation` at commit `aa2daa25583baa10c2fd5f1c65690a0ddc37e7d3` (see VENDOR.json).
Temporary pin: `scripts/vendor-linejs.mjs` only accepts the
`browser-standard` branch, so the relation change was synced by hand
(only `base/service/relation/mod.ts` differs from the previous pin).
After ticket-relation lands on browser-standard, refresh with the
script below and this note goes away.
Browser-standard linejs: thrift TBinary/TCompact and crypto
(AES/MD5/SHA-1/SHA-256/RSA/X25519) are in-house implementations,
no Buffer / node:* / polyfill dependencies on the base path.

Do not edit by hand. Refresh with:

```sh
git -C ../linejs checkout browser-standard
node scripts/vendor-linejs.mjs
```

License: MIT (see LICENSE).
