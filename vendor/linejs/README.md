# vendored linejs (browser-standard)

Copy of `packages/linejs/base` and `packages/types` from
[piloking/linejs](https://github.com/piloking/linejs) branch
`browser-standard` at commit `d09b11cf7a0fbb39a864415d2830fca93bc3bdf2` (see VENDOR.json).
Browser-standard linejs: thrift TBinary/TCompact and crypto
(AES/MD5/SHA-1/SHA-256/RSA/X25519) are in-house implementations,
no Buffer / node:* / polyfill dependencies on the base path.

Do not edit by hand. Refresh with:

```sh
git -C ../linejs checkout browser-standard
node scripts/vendor-linejs.mjs
```

License: MIT (see LICENSE).
